import { describe, it, expect } from 'vitest';
import { deliveryFailureOf } from '../email/delivery-failure';

/** SendEmail's final error: the last Resend error as its cause (email.ts). */
const resendError = (statusCode: number | null, name: string, message = 'x') =>
	new Error('Unable to send email after 1 attempt. Please try again later.', { cause: { statusCode, name, message } });

describe('deliveryFailureOf (#226)', () => {
	it('blames the address only when the address is the problem', () => {
		expect(deliveryFailureOf(new Error('Invalid email address')).reason).toBe('address');
		expect(deliveryFailureOf(resendError(422, 'validation_error', 'Invalid `to` field.'))).toEqual({ reason: 'address', status: 422, providerError: 'validation_error' });
		expect(deliveryFailureOf(resendError(400, 'validation_error', 'Invalid `to` field.')).reason).toBe('address');
	});

	it('a revoked, invalid or send-restricted key is ours, whatever status Resend uses', () => {
		expect(deliveryFailureOf(resendError(401, 'validation_error', 'API key is invalid'))).toEqual({ reason: 'key-rejected', status: 401, providerError: 'validation_error' });
		expect(deliveryFailureOf(resendError(403, 'invalid_api_key')).reason).toBe('key-rejected');
		expect(deliveryFailureOf(resendError(400, 'validation_error', 'API key is invalid')).reason).toBe('key-rejected');
		expect(deliveryFailureOf(resendError(null, 'missing_api_key')).reason).toBe('key-rejected');
		expect(deliveryFailureOf(new Error('Missing required secret: RESEND_API_KEY')).reason).toBe('missing-key');
	});

	it('outages, rate limits and network failures are ours', () => {
		expect(deliveryFailureOf(resendError(500, 'internal_server_error')).reason).toBe('provider-error');
		expect(deliveryFailureOf(resendError(503, 'application_error')).reason).toBe('provider-error');
		expect(deliveryFailureOf(resendError(429, 'rate_limit_exceeded')).reason).toBe('rate-limited');
		expect(deliveryFailureOf(resendError(429, 'daily_quota_exceeded')).reason).toBe('rate-limited');
		expect(deliveryFailureOf(resendError(null, 'application_error')).reason).toBe('network');
		expect(deliveryFailureOf(new Error('Unable to send email', { cause: new TypeError('fetch failed') })).reason).toBe('network');
		expect(deliveryFailureOf(new Error('template broke')).reason).toBe('other');
	});

	it('never carries Resend’s message (it can quote the address)', () => {
		const failure = deliveryFailureOf(resendError(422, 'validation_error', 'Invalid `to` field: someone@example.com'));
		expect(JSON.stringify(failure)).not.toContain('someone@example.com');
	});
});
