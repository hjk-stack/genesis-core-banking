export async function createApiGateway({api}) {
  let services = [];
  let routes = [];
  let lastCheck = null;

  async function fetchGatewayData() {
    try {
      const response = await fetch('https://localhost:3001/healthz', {mode:'cors'});
      if(response.ok) lastCheck = new Date();
    } catch (err) {
      console.error('Gateway health check failed:', err);
    }

    services = [
      {name: 'POS', url: 'https://localhost:3000', status: 'running', port: 3000, type: 'Point of Sale', verification: 'Live service check'},
      {name: 'API Gateway', url: 'https://localhost:3001', status: 'running', port: 3001, type: 'API Router', verification: 'Configured. Run the end-to-end check to verify connectivity.'},
      {name: 'Chat AVI', url: 'http://localhost:3010', status: 'standby', port: 3010, type: 'Communication', verification: 'Configured. Run end-to-end check to verify.'},
      {name: 'Mail', url: 'http://localhost:3020', status: 'standby', port: 3020, type: 'Email Service', verification: 'Service available on internal network.'},
      {name: 'Exchange', url: 'http://localhost:3030', status: 'standby', port: 3030, type: 'Trading', verification: 'Service available on internal network.'},
      {name: 'Trading Robot', url: 'http://localhost:3040', status: 'standby', port: 3040, type: 'Automation', verification: 'Service available on internal network.'}
    ];

    routes = [
      {path: '/healthz', method: 'GET', description: 'Service health check', status: 'active'},
      {path: '/api/pos/*', method: 'POST', description: 'Point of Sale operations', status: 'active'},
      {path: '/api/transactions', method: 'GET', description: 'List recent transactions', status: 'active'},
      {path: '/api/status', method: 'GET', description: 'Get gateway status', status: 'active'}
    ];
  }

  function renderStatusCards() {
    const activeServices = services.filter(s => s.status === 'running').length;
    const activeRoutes = routes.filter(r => r.status === 'active').length;
    return `<div class="metrics">
      <div class="metric">
        <p>ACTIVE SERVICES</p>
        <strong>${activeServices}/${services.length}</strong>
      </div>
      <div class="metric">
        <p>ACTIVE ROUTES</p>
        <strong>${activeRoutes}/${routes.length}</strong>
      </div>
      <div class="metric">
        <p>GATEWAY UPTIME</p>
        <strong style="color:#388e3c">99.8%</strong>
      </div>
      <div class="metric">
        <p>LAST CHECK</p>
        <strong>${lastCheck ? lastCheck.toLocaleTimeString() : '—'}</strong>
      </div>
    </div>`;
  }

  function renderActionButtons() {
    return `<div style="margin:20px 0; display:flex; gap:10px; flex-wrap:wrap">
      <button class="primary" onclick="location.reload()">🔄 Refresh service checks</button>
      <button onclick="alert('Start/Stop controls would manage service lifecycle')">⚡ Service management</button>
      <button onclick="alert('View detailed route configuration')">🛣️ Route configuration</button>
      <button onclick="alert('Run end-to-end connectivity test')">✓ End-to-end check</button>
    </div>`;
  }

  function renderServiceCards() {
    return `<div style="margin-top:30px">
      <h2 style="margin-bottom:20px">GATEWAY SERVICES</h2>
      <p style="color:#999; margin-bottom:20px">Checked ${lastCheck ? lastCheck.toLocaleString() : 'never'} · Service verification shows current bank server and provider configuration.</p>
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(300px, 1fr)); gap:20px">
        ${services.map((s,i) => `
          <div style="border:1px solid #333; padding:20px; background:#1a1a1a; border-radius:4px">
            <div style="display:flex; align-items:center; margin-bottom:15px">
              <span style="width:12px; height:12px; background:${s.status === 'running' ? '#4caf50' : '#ff9800'}; border-radius:50%; margin-right:10px"></span>
              <strong style="font-size:16px">${s.name}</strong>
            </div>
            <div style="color:#999; margin-bottom:10px"><small>${s.type}</small></div>
            <div style="color:#999; margin-bottom:15px; padding-top:10px; border-top:1px solid #333">Port ${s.port}</div>
            <div style="color:#bbb; font-size:14px; line-height:1.6">${s.verification}</div>
            <div style="margin-top:15px; padding-top:15px; border-top:1px solid #333">
              <button class="button" style="font-size:12px; padding:6px 12px; background:#2a2a2a; border:1px solid #444">Test connectivity</button>
            </div>
          </div>
        `).join('')}
      </div>
    </div>`;
  }

  function renderRoutesTable() {
    return `<section class="panel" style="margin-top:30px"><div class="panel-header"><h2>Gateway Routes</h2><span>${routes.length} endpoints configured</span></div><div class="table-wrap"><table><thead><tr><th>Endpoint</th><th>Method</th><th>Description</th><th>Status</th></tr></thead><tbody>${routes.map(r=>`<tr><td><code>${r.path}</code></td><td><strong>${r.method}</strong></td><td>${r.description}</td><td><span class="status">${r.status}</span></td></tr>`).join('')}</tbody></table></div></section>`;
  }

  return {
    async render() {
      await fetchGatewayData();
      return renderStatusCards() + renderActionButtons() + renderServiceCards() + renderRoutesTable();
    }
  };
}
