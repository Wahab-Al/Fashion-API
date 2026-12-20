import pool from '../../config/database/db'
import { IUser } from '../../interfaces/IUser'
import { RowDataPacket } from 'mysql2'

//#region User Service

// Get all users from DB
export const getAllUsersService = async (limit = 100, offset = 0): Promise<Partial<IUser>[]> => {
  const [rows] = await pool.execute(
    'SELECT uuid, name, surname, email, role, created_at, updated_at FROM users LIMIT ? OFFSET ?',
    [limit, offset]
  )
  return rows as Partial<IUser>[]
}

// Get single user by uuid
export const getUserByUuidService = async (uuid: string) : Promise<Partial<IUser>> =>{
  const [rows] = await pool.execute<RowDataPacket[]>(
    'SELECT uuid, name, surname, email, role, created_at, updated_at FROM users WHERE uuid = ?',
    [uuid]
  )
  if(rows.length === 0){
    throw new Error('User not found')
  }
  return rows[0] as Partial<IUser>
}

// Update user details (self-service profile fields only).
// SECURITY (C-01): `role` is deliberately NOT updatable here. This service is
// shared by every self-service update path, so it must never write a
// client-supplied role — there is no admin role-management endpoint, and
// role changes must not be reachable from a profile update. Callers also
// reject a `role` field explicitly (see userController) for a clear 403.
export const updateUserService = async (uuid: string, userData: Partial<IUser>) : Promise<void> =>{
  const { name, surname, email } = userData

  const [rows] = await pool.execute<RowDataPacket[]>('SELECT uuid FROM users WHERE uuid = ?', [uuid])
  if(rows.length === 0) {
    throw new Error('Target user not found')
  }

  await pool.execute(
    'UPDATE users SET name = COALESCE(?, name), surname = COALESCE(?, surname), email = COALESCE(?, email) WHERE uuid = ?',
    [name ?? null, surname ?? null, email ?? null, uuid]
  )
}

// Returns true only when the DB-recorded role for this user is 'admin'.
// SECURITY (C-02): authorization decisions must use this DB-verified role,
// never the unverified `role` claim copied from the JWT by authMiddleware.
export const isAdminUserService = async (uuid: string) : Promise<boolean> =>{
  const [rows] = await pool.execute<RowDataPacket[]>(
    'SELECT role FROM users WHERE uuid = ?',
    [uuid]
  )
  return rows.length > 0 && rows[0].role === 'admin'
}

// Delete user from system entirely
export const deleteUserService = async (uuid: string): Promise<void> => { 
  const [rows] = await pool.execute<RowDataPacket[]>( 
    'SELECT uuid FROM users WHERE uuid = ?', [uuid] ) 
  if (rows.length === 0) { 
    throw new Error('Target user not found') 
  } 
  await pool.execute( 'DELETE FROM users WHERE uuid = ?', [uuid] ) 
}

//#endregion