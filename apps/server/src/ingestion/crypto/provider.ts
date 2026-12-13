export class CryptoProviderFailure extends Error {
  constructor(
    readonly code:
      | 'crypto_provider_rejected'
      | 'crypto_provider_unavailable'
      | 'crypto_provider_invalid_response'
      | 'crypto_provider_rate_limited',
  ) {
    super(code);
  }
}
