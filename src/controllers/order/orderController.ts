import { Request, Response } from 'express'
import {
  getUserOrdersService, getOrderByUuidService, createOrderService,
  updateOrderStatusService, deleteOrderService, savePaymentIntentService, cancelOrderPaymentSetupService,
} from '../../services/order/orderService'
import { OrderInputError } from '../../services/order/orderInput'
import { createPaymentIntent, PaymentGatewayError } from '../../services/payment/paymentGatewayClient'

export const getUserOrders = async (request: Request, response: Response): Promise<void> => {
  try {
    response.status(200).json({ data: await getUserOrdersService(request.user!.uuid) })
  } catch { response.status(500).json({ error: 'Could not load orders' }) }
}
export const getOrderByUuid = async (request: Request, response: Response): Promise<void> => {
  try {
    response.status(200).json({ data: await getOrderByUuidService(String(request.params.uuid), request.user!.uuid) })
  } catch (error: unknown) {
    response.status(404).json({ error: error instanceof Error ? error.message : 'Order not found' })
  }
}
export const createOrder = async (request: Request, response: Response): Promise<void> => {
  let orderUuid: string | undefined
  let paymentMayExist = false
  try {
    const order = await createOrderService(request.user!.uuid, request.body?.items)
    orderUuid = order.uuid
    const payment = await createPaymentIntent({
      orderUuid: order.uuid, amountMinorUnits: order.amount_minor_units, currency: 'eur',
    })
    paymentMayExist = true
    await savePaymentIntentService(order.uuid, payment.paymentIntentId)
    response.status(201).json({
      message: 'Order created; payment is pending',
      data: { order: { uuid: order.uuid, total_price: order.total_price, status: order.status }, payment },
    })
  } catch (error: unknown) {
    if (orderUuid && !paymentMayExist && !(error instanceof PaymentGatewayError && error.paymentMayExist)) {
      try { await cancelOrderPaymentSetupService(orderUuid) } catch { /* preserve original failure */ }
    }
    if (error instanceof OrderInputError) {
      response.status(400).json({ error: error.message })
      return
    }
    if (error instanceof PaymentGatewayError) {
      response.status(503).json({ error: error.message })
      return
    }
    console.error('Order creation failed', error)
    response.status(500).json({ error: 'Unable to create the order and payment' })
  }
}
export const updateOrderStatus = async (request: Request, response: Response): Promise<void> => {
  try {
    const { status } = request.body
    if (!status) { response.status(400).json({ error: 'Status is required' }); return }
    if (!['pending', 'processing', 'delivered', 'cancelled'].includes(status)) {
      response.status(400).json({ error: 'Invalid order status' }); return
    }
    await updateOrderStatusService(String(request.params.uuid), status, request.user!.uuid, true)
    response.status(200).json({ message: 'Order status updated successfully' })
  } catch (error: any) { response.status(500).json({ error: error.message }) }
}
export const deleteOrder = async (request: Request, response: Response): Promise<void> => {
  try {
    await deleteOrderService(String(request.params.uuid))
    response.status(200).json({ message: 'Order deleted successfully' })
  } catch (error: any) { response.status(500).json({ error: error.message }) }
}
