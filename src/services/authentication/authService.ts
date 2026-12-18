import pool from "../../config/database/db";
import argon2 from "argon2";
import { v7 as uuidv7 } from 'uuid'
import { IUser } from "../../interfaces/IUser";

type RegistrationData = Pick<IUser, 'name' | 'surname' | 'email' | 'password'>

//#region Authentication Service

export const registerService = async (userData: RegistrationData)
: Promise<{ user: Partial<IUser> }> => {
  const { name, surname, email, password } = userData

  const [rows] = await pool.execute(
    'SELECT id FROM users WHERE email = ?', [email]
  )

  if ((rows as unknown[]).length > 0) {
    throw new Error('Email already registered')
  }

  const hashedPassword = await argon2.hash(password)
  const uuid = uuidv7()

  // Session tokens are persisted separately in the tokens table as hashes.
  await pool.execute(
    `INSERT INTO users (uuid, name, surname, email, password, role)
      VALUES (?, ?, ?, ?, ?, ?)` ,
    [uuid, name, surname, email, hashedPassword, 'customer']
  )

  return {
    user: { uuid, name, surname, email, role: 'customer' }
  }
}

export const loginService = async (email: string, password: string)
: Promise<{ user: Partial<IUser> }> => {
  const [rows] = await pool.execute(
    'SELECT * FROM users WHERE email = ?', [email]
  )

  const users = rows as IUser[]
  if (users.length === 0) {
    throw new Error('Invalid email or password')
  }

  const user = users[0]
  const isValidPassword = await argon2.verify(user.password, password)
  if (!isValidPassword) {
    throw new Error('Invalid email or password')
  }

  return {
    user: { uuid: user.uuid, name: user.name, surname: user.surname, email: user.email, role: user.role }
  }
}

//#endregion
