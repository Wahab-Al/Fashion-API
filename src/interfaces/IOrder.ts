export interface IOrder{
  id: number, 
  uuid: string, // UUID
  total_price: number, 
  user_id: number, 
  status: 'pending' | 'processing' | 'delivered' | 'cancelled', 
  payment_status: 'pending' | 'succeeded' | 'failed' | 'canceled',
  created_at: Date,
  updated_at: Date
}
