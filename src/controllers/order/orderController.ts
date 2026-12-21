import crypto from 'node:crypto'
import { NextFunction, Request, Response } from 'express'
import { NotFoundError } from '../../errors/AppError'
import { parsePaginationParams } from '../../validators/pagination.validator'
import {
  getUserOrdersService, getOrderByUuidService, createOrderService,
  updateOrderStatusService, deleteOrderService, savePaymentIntentService, cancelOrderPaymentSetupService,
  claimOrderIdempotencyKey, acquireOrderIdempotencyResume, completeOrderIdempotencyKey, failOrderIdempotencyKey,
  IdempotencyConflictError, IdempotencyInProgressError, InvalidOrderStatusTransitionError,
} from '../../services/order/orderService'
import { OrderInputError, parseOrderItems } from '../../services/order/orderInput'
import { createPaymentIntent, PaymentGatewayError } from '../../services/payment/paymentGatewayClient'
import { sanitizeRequestPath } from '../../config/logger'
import { getRequestLogger } from '../../middleware/httpLogger'

export const getUserOrders = async (request: Request, response: Response, next: NextFunction): Promise<void> => {
  try {
    const { limit, offset } = parsePaginationParams(request.query)
    response.status(200).json({ data: await getUserOrdersService(request.user!.uuid, limit, offset) })
  } catch (error) { next(error) }
}
export const getOrderByUuid = async (request: Request, response: Response, next: NextFunction): Promise<void> => {
  try {
    response.status(200).json({ data: await getOrderByUuidService(String(request.params.uuid), request.user!.uuid) })
  } catch (error: unknown) {
    next(new NotFoundError('Order not found'))
  }
}

/**
 * Creates an order and its payment intent.
 *
 * Phase 1 (A-05): when the client sends an `Idempotency-Key` header the
 * request is deduplicated per authenticated user (see orderService):
 *  - same key + same payload after completion → stored response replayed
 *    (201, same envelope), no new order/intent;
 *  - same key + different payload → 409;
 *  - same key while the first attempt is still in flight (no order yet)
 *    → 409 in-progress, client should retry with the same key;
 *  - same key after an interrupted attempt that already created the
 *    order → resumed against that order, but only by the single holder
 *    of a time-boxed resume lease (others get 409 and never reach the
 *    gateway). The gateway client sends no idempotency key of its own,
 *    so this lease is what prevents concurrent duplicate intents.
 * Without the header the previous behaviour is preserved exactly.
 * Server-side pricing is unchanged: amounts always come from the DB.
 */
export const createOrder = async (request: Request, response: Response, next: NextFunction): Promise<void> => {
  let orderUuid: string | undefined
  let paymentMayExist = false
  let idempotencyKey: string | undefined
  // Every attempt (initial or resumed) operates under this unguessable
  // owner token; only its holder may complete/release the claim (Issue 2/3).
  let attemptToken: string | undefined
  try {
    const userUuid = request.user!.uuid
    const rawIdempotencyKey = request.get('Idempotency-Key')?.trim()
    if (rawIdempotencyKey && (rawIdempotencyKey.length > 255 || /\s/.test(rawIdempotencyKey))) {
      response.status(400).json({ error: 'Invalid Idempotency-Key header' })
      return
    }
    idempotencyKey = rawIdempotencyKey || undefined

    type CreatedOrder = Awaited<ReturnType<typeof createOrderService>>
    let order: CreatedOrder | undefined

    if (idempotencyKey) {
      attemptToken = crypto.randomUUID()
      const items = parseOrderItems(request.body?.items)
      const canonical = [...items].sort((a, b) => a.product_id - b.product_id)
      const requestHash = crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex')
      const claim = await claimOrderIdempotencyKey(userUuid, idempotencyKey, requestHash, attemptToken)

      if (claim.state === 'completed') {
        const existing = await getOrderByUuidService(claim.orderUuid, userUuid)
        response.status(201).json({
          message: 'Order created; payment is pending',
          data: {
            order: { uuid: existing.uuid, total_price: existing.total_price, status: existing.status },
            payment: { paymentIntentId: claim.paymentIntentId, clientSecret: claim.clientSecret },
          },
        })
        return
      }

      if (claim.state === 'resume') {
        // Exclusive resume lease under this attempt's token: only its
        // holder may call the gateway for this order; concurrent resumes
        // fail here with 409.
        const acquired = await acquireOrderIdempotencyResume(userUuid, idempotencyKey, requestHash, attemptToken)
        if (acquired.state === 'completed') {
          const existing = await getOrderByUuidService(acquired.orderUuid, userUuid)
          response.status(201).json({
            message: 'Order created; payment is pending',
            data: {
              order: { uuid: existing.uuid, total_price: existing.total_price, status: existing.status },
              payment: { paymentIntentId: acquired.paymentIntentId, clientSecret: acquired.clientSecret },
            },
          })
          return
        }
        if (acquired.state !== 'resume') throw new IdempotencyInProgressError()
        const existing = await getOrderByUuidService(acquired.orderUuid, userUuid)
        if (existing.status !== 'pending') {
          try { await failOrderIdempotencyKey(userUuid, idempotencyKey, attemptToken) } catch { /* preserve conflict below */ }
          throw new IdempotencyConflictError('Idempotency key belongs to an order that is no longer pending')
        }
        orderUuid = existing.uuid
        order = {
          uuid: existing.uuid,
          user_uuid: userUuid,
          total_price: existing.total_price,
          amount_minor_units: Math.round(Number(existing.total_price) * 100),
          status: existing.status,
        } as CreatedOrder
      }
    }

    if (!order) {
      // The claim is linked to the order inside createOrderService's
      // transaction (owner-token guarded), so a crash cannot leave a
      // committed order unknown to the claim row.
      order = await createOrderService(
        userUuid,
        request.body?.items,
        idempotencyKey && attemptToken ? { key: idempotencyKey, ownerToken: attemptToken } : undefined,
      )
      orderUuid = order.uuid
    }

    const payment = await createPaymentIntent({
      orderUuid: order.uuid, amountMinorUnits: order.amount_minor_units, currency: 'eur',
    })
    paymentMayExist = true
    await savePaymentIntentService(order.uuid, payment.paymentIntentId)
    if (idempotencyKey) {
      await completeOrderIdempotencyKey(userUuid, idempotencyKey, order.uuid, payment.paymentIntentId, payment.clientSecret, attemptToken)
    }
    response.status(201).json({
      message: 'Order created; payment is pending',
      data: { order: { uuid: order.uuid, total_price: order.total_price, status: order.status }, payment },
    })
  } catch (error: unknown) {
    const definitivePaymentFailure = !(error instanceof PaymentGatewayError && error.paymentMayExist)
    if (orderUuid && !paymentMayExist && definitivePaymentFailure) {
      try { await cancelOrderPaymentSetupService(orderUuid) } catch { /* preserve original failure */ }
      // Stock was restored by the cancellation; release the claim so the
      // client can retry the same key as a fresh attempt. (Also covers a
      // resumed attempt whose order was just cancelled above.)
      if (idempotencyKey && request.user?.uuid) {
        try { await failOrderIdempotencyKey(request.user.uuid, idempotencyKey, attemptToken) } catch { /* preserve original failure */ }
      }
    } else if (!orderUuid && idempotencyKey && attemptToken && request.user?.uuid) {
      // Issue 3: failure BEFORE any order existed (e.g. insufficient stock
      // in createOrderService) must release this attempt's own claim —
      // the owner-token guard makes releasing another owner's concurrent
      // claim impossible, and a claim that was never inserted is a no-op.
      try { await failOrderIdempotencyKey(request.user.uuid, idempotencyKey, attemptToken) } catch { /* preserve original failure */ }
    }
    if (error instanceof IdempotencyConflictError || error instanceof IdempotencyInProgressError) {
      response.status(409).json({ error: error.message })
      return
    }
    if (error instanceof OrderInputError) {
      response.status(400).json({ error: error.message })
      return
    }
    if (error instanceof PaymentGatewayError) {
      try {
        getRequestLogger(request).error(
          {
            event: 'payment_intent_failed',
            code: 'PAYMENT_PROVIDER_UNAVAILABLE',
            paymentMayExist: error.paymentMayExist,
            method: request.method?.toUpperCase(),
            path: sanitizeRequestPath(request),
          },
          'Payment intent creation failed',
        )
      } catch {
        // Logging failures must never affect the API response contract.
      }
      response.status(503).json({ error: 'Payment service unavailable' })
      return
    }
    next(error)
  }
}
export const updateOrderStatus = async (request: Request, response: Response, next: NextFunction): Promise<void> => {
  try {
    const { status } = request.body
    if (!status) { response.status(400).json({ error: 'Status is required' }); return }
    if (!['pending', 'processing', 'delivered', 'cancelled'].includes(status)) {
      response.status(400).json({ error: 'Invalid order status' }); return
    }
    await updateOrderStatusService(String(request.params.uuid), status, request.user!.uuid, true)
    response.status(200).json({ message: 'Order status updated successfully' })
  } catch (error: any) {
    if (error instanceof InvalidOrderStatusTransitionError) {
      response.status(409).json({ error: error.message })
      return
    }
    // Admin-only route: the service's conflated not-found error is a plain
    // 404 here (authorization already established by adminMiddleware).
    if (error?.message === 'Unauthorized or Order not found') {
      next(new NotFoundError('Order not found'))
      return
    }
    next(error)
  }
}
export const deleteOrder = async (request: Request, response: Response, next: NextFunction): Promise<void> => {
  try {
    await deleteOrderService(String(request.params.uuid))
    response.status(200).json({ message: 'Order deleted successfully' })
  } catch (error: any) {
    if (error?.message === 'Order not found') {
      next(new NotFoundError('Order not found'))
      return
    }
    next(error)
  }
}
