import https from 'https';

describe('getHttpsAgent', () => {
  afterEach(() => {
    delete process.env.NODE_EXTRA_CA_CERTS_CONTENT;
    delete process.env.NODE_EXTRA_CA_CERTS;
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('normalizes escaped newlines in NODE_EXTRA_CA_CERTS_CONTENT', async () => {
    process.env.NODE_EXTRA_CA_CERTS_CONTENT =
      '-----BEGIN CERTIFICATE-----\\nabc\\n-----END CERTIFICATE-----';

    const agentSpy = vi.spyOn(https, 'Agent');
    const { getHttpsAgent } = await import('./getHttpsAgent.js');
    getHttpsAgent();

    expect(agentSpy).toHaveBeenCalledTimes(1);
    const options = agentSpy.mock.calls[0][0] as { ca: string };
    expect(options.ca).toContain('\n');
    expect(options.ca).not.toContain('\\n');
  });
});
