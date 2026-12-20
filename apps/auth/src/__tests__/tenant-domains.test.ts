import { describe, it, expect } from 'vitest';
import { tenantCustomDomains } from '../utils/tenant-domains';

describe('tenantCustomDomains', () => {
  it("maps the request's own hosts, without ports, to its tenant", () => {
    const request = new Request('http://localhost:3301/authorize', { headers: { host: 'auth.stage.alummahnow.net' } });
    expect([...tenantCustomDomains(request)]).toEqual([['localhost', 'default'], ['auth.stage.alummahnow.net', 'default']]);
  });
});
