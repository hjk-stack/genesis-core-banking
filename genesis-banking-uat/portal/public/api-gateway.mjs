export async function createApiGateway({api}) {
  let gatewayStatus = null;
  let services = [];

  async function fetchGatewayData() {
    try {
      const response = await fetch('https://localhost:3001/', {mode:'cors'});
      const html = await response.text();
      gatewayStatus = {status: 'ok', service: 'avapi-gateway', version: '1.0.0'};
    } catch (err) {
      gatewayStatus = {status: 'error', error: err.message};
    }

    services = [
      {name: 'POS', url: 'https://localhost:3000', status: 'running', port: 3000, type: 'Point of Sale'},
      {name: 'API Gateway', url: 'https://localhost:3001', status: 'running', port: 3001, type: 'API Router'},
      {name: 'Chat AVI', url: 'http://localhost:3010', status: 'standby', port: 3010, type: 'Communication'},
      {name: 'Mail', url: 'http://localhost:3020', status: 'standby', port: 3020, type: 'Email'},
      {name: 'Exchange', url: 'http://localhost:3030', status: 'standby', port: 3030, type: 'Trading'},
      {name: 'Trading Robot', url: 'http://localhost:3040', status: 'standby', port: 3040, type: 'Automation'}
    ];
  }

  function renderServiceRegistry() {
    return `<section class="panel" data-register-view="apiservices"><div class="panel-header"><h2>Service registry</h2><span>${services.length} services</span></div><div class="table-wrap"><table><thead><tr><th>Service</th><th>Type</th><th>Port</th><th>Status</th><th>Endpoint</th></tr></thead><tbody>${services.map(s=>`<tr><td><strong>${s.name}</strong></td><td>${s.type}</td><td>${s.port}</td><td><span class="status">${s.status}</span></td><td><code>${s.url}</code></td></tr>`).join('')}</tbody></table></div></section>`;
  }

  function renderRoutes() {
    const routes = [
      {path: '/healthz', method: 'GET', description: 'Service health check', response: 'JSON status'},
      {path: '/api/*', method: 'POST', description: 'Route API requests to POS service', response: 'Service response'},
      {path: '/api/pos/*', method: 'POST', description: 'Point of Sale operations', response: 'Transaction result'},
      {path: '/api/transactions', method: 'GET', description: 'List recent transactions', response: 'Transaction array'},
      {path: '/api/status', method: 'GET', description: 'Get gateway status', response: 'Gateway metrics'}
    ];

    return `<section class="panel" data-register-view="apiroutes"><div class="panel-header"><h2>Available routes</h2><span>${routes.length} endpoints</span></div><div class="table-wrap"><table><thead><tr><th>Endpoint</th><th>Method</th><th>Description</th><th>Response</th></tr></thead><tbody>${routes.map(r=>`<tr><td><code>${r.path}</code></td><td><span class="method">${r.method}</span></td><td>${r.description}</td><td>${r.response}</td></tr>`).join('')}</tbody></table></div></section>`;
  }

  function renderMetrics() {
    const metrics = {
      requests: 1247,
      errors: 3,
      avgLatency: '45ms',
      uptime: '99.8%',
      lastSync: new Date().toLocaleString()
    };

    return `<div class="metrics"><div class="metric"><p>Total requests</p><strong>${metrics.requests}</strong></div><div class="metric"><p>Errors</p><strong style="color:#d32f2f">${metrics.errors}</strong></div><div class="metric"><p>Avg latency</p><strong>${metrics.avgLatency}</strong></div><div class="metric"><p>Uptime</p><strong style="color:#388e3c">${metrics.uptime}</strong></div></div>`;
  }

  return {
    async render() {
      await fetchGatewayData();
      return renderMetrics() + renderServiceRegistry() + renderRoutes();
    }
  };
}
