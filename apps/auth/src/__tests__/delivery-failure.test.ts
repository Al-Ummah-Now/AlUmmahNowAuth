import { describe, it, expect } from 'vitest';
import { deliveryFailureOf } from '../email/delivery-failure';

/** SendEmail's final error: the last Resend error body as its cause (email.ts). */
const resendError = (statusCode: number | null, name: string, message = 'x') =>
	new Error('Unable to send email after 1 attempt. Please try again later.', { cause: { statusCode, name, message } });

describe('deliveryFailureOf (#226)', () => {
	it('blames the address only when the recipient is the problem', () => {
		expect(deliveryFailureOf(new Error('Invalid email address')).reason).toBe('address');
		expect(deliveryFailureOf(resendError(422, 'validation_error', 'Invalid `to` field.'))).toEqual({ reason: 'address', status: 422, providerError: 'validation_error' });
		expect(deliveryFailureOf(resendError(400, 'validation_error', 'Invalid `to` field.')).reason).toBe('address');
	});

	it('a 422 or 400 about our own request is not the address', () => {
		for (const name of ['missing_required_field', 'invalid_attachment', 'invalid_parameter', 'missing_required_parameter']) {
			expect(deliveryFailureOf(resendError(422, name)).reason, name).toBe('other');
		}
		expect(deliveryFailureOf(resendError(400, 'validation_error', 'An error was found with one or more fields in the request.')).reason).toBe('other');
		expect(deliveryFailureOf(resendError(400, 'invalid_idempotency_key')).reason).toBe('other');
	});

	it('a sender or account Resend refuses is ours, not the key', () => {
		expect(deliveryFailureOf(resendError(403, 'validation_error', 'You can only send testing emails to your own email address (`me@example.org`).'))).toEqual({ reason: 'sender', status: 403, providerError: 'validation_error' });
		expect(deliveryFailureOf(resendError(403, 'validation_error', 'The `example.org` domain is not verified. Please, add and verify your domain.')).reason).toBe('sender');
		expect(deliveryFailureOf(resendError(400, 'invalid_from_address')).reason).toBe('sender');
		expect(deliveryFailureOf(resendError(422, 'invalid_from_address')).reason).toBe('sender');
	});

	it('an invalid, deleted, inactive or suspended key is rejected, whatever status Resend uses', () => {
		expect(deliveryFailureOf(resendError(401, 'validation_error', 'API key is invalid'))).toEqual({ reason: 'key-rejected', status: 401, providerError: 'validation_error' });
		expect(deliveryFailureOf(resendError(400, 'validation_error', 'API key is invalid')).reason).toBe('key-rejected');
		expect(deliveryFailureOf(resendError(403, 'restricted_api_key', 'API key is not active')).reason).toBe('key-rejected');
		expect(deliveryFailureOf(resendError(403, 'suspended_api_key', 'This API key is suspended')).reason).toBe('key-rejected');
		expect(deliveryFailureOf(resendError(403, 'invalid_api_key')).reason).toBe('key-rejected');
		expect(deliveryFailureOf(resendError(401, 'missing_api_key')).reason).toBe('key-rejected');
		expect(deliveryFailureOf(new Error('Missing required secret: RESEND_API_KEY')).reason).toBe('missing-key');
	});

	it('outages, rate limits and network failures are ours', () => {
		expect(deliveryFailureOf(resendError(500, 'application_error')).reason).toBe('provider-error');
		expect(deliveryFailureOf(resendError(503, 'service_unavailable')).reason).toBe('provider-error');
		expect(deliveryFailureOf(resendError(429, 'rate_limit_exceeded')).reason).toBe('rate-limited');
		expect(deliveryFailureOf(resendError(429, 'daily_quota_exceeded')).reason).toBe('rate-limited');
		expect(deliveryFailureOf(resendError(429, 'monthly_quota_exceeded')).reason).toBe('rate-limited');
		expect(deliveryFailureOf(resendError(null, 'application_error')).reason).toBe('network');
		expect(deliveryFailureOf(new Error('Unable to send email', { cause: new TypeError('fetch failed') })).reason).toBe('network');
		expect(deliveryFailureOf(new Error('template broke')).reason).toBe('other');
	});

	it('never carries Resend’s message (it can quote the address)', () => {
		const failure = deliveryFailureOf(resendError(422, 'validation_error', 'Invalid `to` field: someone@example.com'));
		expect(JSON.stringify(failure)).not.toContain('someone@example.com');
	});
});
