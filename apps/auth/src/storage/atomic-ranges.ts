/**
 * openauth_atomic key ranges of the issuer's short-lived records (keys are the storage key joined
 * with "::"; ':' is 0x3A, ';' 0x3B, so [prefix + '::', prefix + ':;') is exactly that family).
 */
export const CODE_RANGE = ['oauth:code::', 'oauth:code:;'] as const;
export const CODE_USED_RANGE = ['oauth:code_used::', 'oauth:code_used:;'] as const;
export const DEVICE_RANGE = ['oauth:device::', 'oauth:device:;'] as const;
/** Native passkey challenges (sign-in and registration), 2 minutes, single use. */
export const NATIVE_PASSKEY_RANGE = ['oauth:native-passkey::', 'oauth:native-passkey:;'] as const;
/** The hash of a password saved in the last two minutes (storage/auth-storage.ts), and the lock while one is saved. */
export const RECENT_PASSWORD_RANGE = ['recent_password::', 'recent_password:;'] as const;
export const PASSWORD_LOCK_RANGE = ['password_lock::', 'password_lock:;'] as const;
/** How many sign-up and Forgot password codes an address got, for a day (security/sign-up-codes.ts). */
export const SIGN_UP_CODES_RANGE = ['sign_up_codes::', 'sign_up_codes:;'] as const;
/** How many passkey codes an account got, for an hour (security/passkey-codes.ts). */
export const PASSKEY_CODES_RANGE = ['passkey_codes::', 'passkey_codes:;'] as const;
/** When an email's password last changed, for 15 minutes (openauth's password provider). */
export const PASSWORD_CHANGED_RANGE = ['password:changed::', 'password:changed:;'] as const;
/** The account that is getting an address, while its records are deleted (services/d1-user-service.ts). */
export const ADDRESS_CLAIM_RANGE = ['address_claim::', 'address_claim:;'] as const;
