import pool from "../../config/database/db";
import argon2 from "argon2";
import { v7 as uuidv7 } from 'uuid'
import { IUser } from "../../interfaces/IUser";
import { ConflictError, UnauthorizedError } from "../../errors/AppError";

type RegistrationData = Pick<IUser, 'name' | 'surname' | 'email' | 'password'>

// Explicit Argon2id parameters (OWASP-recommended interactive profile).
// Verification reads parameters from the stored PHC hash, so existing
// password hashes remain valid after this change.
export const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const

// Dummy hash verified on the unknown-email path so login timing does not
// reveal whether an account exists (response-shape equalization).
let dummyHashPromise: Promise<string> | undefined
const getDummyPasswordHash = (): Promise<string> =>
  (dummyHashPromise ??= argon2.hash('dummy-password-for-timing-equalization', ARGON2_OPTIONS))

//#region Authentication Service

export const registerService = async (userData: RegistrationData)
: Promise<{ user: Partial<IUser> }> => {
  const { name, surname, email, password } = userData

  const [rows] = await pool.execute(
    'SELECT id FROM users WHERE email = ?', [email]
  )

  if ((rows as unknown[]).length > 0) {
    throw new ConflictError('Email already registered')
  }

  const hashedPassword = await argon2.hash(password, ARGON2_OPTIONS)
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
    // Equalize timing with the wrong-password path (still generic 401).
    await argon2.verify(await getDummyPasswordHash(), password).catch(() => false)
    throw new UnauthorizedError('Invalid email or password')
  }

  const user = users[0]
  const isValidPassword = await argon2.verify(user.password, password)
  if (!isValidPassword) {
    throw new UnauthorizedError('Invalid email or password')
  }

  return {
    user: { uuid: user.uuid, name: user.name, surname: user.surname, email: user.email, role: user.role }
  }
}

//#endregion
