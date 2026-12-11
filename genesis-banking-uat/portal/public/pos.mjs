export async function createPOS({api}) {
  let transactions = [];
  let printerStatus = {status: 'ready', model: 'Thermal-80mm', temperature: 55, paperLevel: 92};
  let opticalStatus = {status: 'active', model: '2D-Barcode-Scanner', battery: 85, lastScan: null};
  let watchdog = {status: 'active', lastCheck: new Date(), uptime: '99.9%', alerts: 0};
  let currentTransaction = null;

  async function initPOS() {
    try {
      const response = await fetch('https://localhost:3000/healthz', {mode:'cors'});
      if(response.ok) watchdog.lastCheck = new Date();
    } catch (err) {
      console.error('POS health check failed:', err);
    }
  }

  function generateTransactionId() {
    return 'TXN-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9).toUpperCase();
  }

  function renderStatusBar() {
    return `<div style="display:grid; grid-template-columns:repeat(4, 1fr); gap:12px; margin-bottom:20px; padding-bottom:20px; border-bottom:1px solid #333">
      <div style="text-align:center; padding:12px; background:#1a1a1a; border:1px solid #333; border-radius:3px">
        <div style="font-size:11px; color:#999; text-transform:uppercase; margin-bottom:4px">PRINTER</div>
        <div style="font-size:14px; color:${printerStatus.status === 'ready' ? '#4caf50' : '#ff9800'}; font-weight:bold">${printerStatus.status}</div>
        <div style="font-size:10px; color:#666; margin-top:4px">${printerStatus.paperLevel}% paper</div>
      </div>
      <div style="text-align:center; padding:12px; background:#1a1a1a; border:1px solid #333; border-radius:3px">
        <div style="font-size:11px; color:#999; text-transform:uppercase; margin-bottom:4px">SCANNER</div>
        <div style="font-size:14px; color:${opticalStatus.status === 'active' ? '#4caf50' : '#ff9800'}; font-weight:bold">${opticalStatus.status}</div>
        <div style="font-size:10px; color:#666; margin-top:4px">${opticalStatus.battery}% battery</div>
      </div>
      <div style="text-align:center; padding:12px; background:#1a1a1a; border:1px solid #333; border-radius:3px">
        <div style="font-size:11px; color:#999; text-transform:uppercase; margin-bottom:4px">WATCHDOG</div>
        <div style="font-size:14px; color:${watchdog.status === 'active' ? '#4caf50' : '#ff9800'}; font-weight:bold">${watchdog.status}</div>
        <div style="font-size:10px; color:#666; margin-top:4px">${watchdog.alerts} alerts</div>
      </div>
      <div style="text-align:center; padding:12px; background:#1a1a1a; border:1px solid #333; border-radius:3px">
        <div style="font-size:11px; color:#999; text-transform:uppercase; margin-bottom:4px">UPTIME</div>
        <div style="font-size:14px; color:#4caf50; font-weight:bold">${watchdog.uptime}</div>
        <div style="font-size:10px; color:#666; margin-top:4px">Last check ok</div>
      </div>
    </div>`;
  }

  function renderPOSTerminal() {
    return `<div style="margin-bottom:30px">
      <h2 style="margin-bottom:15px">POS TERMINAL</h2>
      <div style="display:grid; grid-template-columns:2fr 1fr; gap:20px">
        <div style="border:2px solid #333; padding:20px; background:#1a1a1a; border-radius:4px">
          <div style="display:grid; grid-template-columns:repeat(2, 1fr); gap:10px; margin-bottom:20px">
            <input type="text" placeholder="Item code or barcode" id="barcode-input" style="padding:10px; background:#0d0d0d; border:1px solid #444; color:#fff; border-radius:3px; font-size:12px; grid-column:span 2" autofocus>
            <input type="number" placeholder="Quantity" value="1" style="padding:10px; background:#0d0d0d; border:1px solid #444; color:#fff; border-radius:3px; font-size:12px">
            <input type="number" placeholder="Price" step="0.01" style="padding:10px; background:#0d0d0d; border:1px solid #444; color:#fff; border-radius:3px; font-size:12px">
            <button onclick="window.posAddItem()" style="padding:10px; background:#2a4d2a; border:1px solid #4caf50; color:#4caf50; cursor:pointer; border-radius:3px; font-size:12px; font-weight:bold; grid-column:span 2">➕ Add item</button>
          </div>

          <div style="background:#0d0d0d; padding:10px; border-radius:3px; margin-bottom:15px; min-height:150px; max-height:200px; overflow-y:auto">
            <table style="width:100%; font-size:11px; color:#999">
              <thead>
                <tr style="border-bottom:1px solid #333">
                  <th style="text-align:left; padding:5px">Item</th>
                  <th style="text-align:right; padding:5px">Qty</th>
                  <th style="text-align:right; padding:5px">Price</th>
                  <th style="text-align:right; padding:5px">Total</th>
                </tr>
              </thead>
              <tbody id="pos-items">
                <tr><td colspan="4" style="text-align:center; padding:20px; color:#666">No items added</td></tr>
              </tbody>
            </table>
          </div>

          <div style="background:#1a4d2e; padding:15px; border-radius:3px; margin-bottom:15px">
            <div style="display:flex; justify-content:space-between; margin-bottom:8px">
              <span style="color:#999">Subtotal:</span>
              <span style="color:#fff">€0.00</span>
            </div>
            <div style="display:flex; justify-content:space-between; margin-bottom:8px">
              <span style="color:#999">Tax (19%):</span>
              <span style="color:#fff">€0.00</span>
            </div>
            <div style="display:flex; justify-content:space-between; border-top:1px solid #4caf50; padding-top:8px; font-size:14px; font-weight:bold">
              <span>TOTAL:</span>
              <span style="color:#4caf50">€0.00</span>
            </div>
          </div>

          <div style="display:grid; grid-template-columns:repeat(3, 1fr); gap:8px">
            <button onclick="window.posClear()" style="padding:10px; background:#2a2a2a; border:1px solid #666; color:#fff; cursor:pointer; border-radius:3px; font-size:11px">Clear</button>
            <button onclick="window.posVoid()" style="padding:10px; background:#4d2a2a; border:1px solid #d32f2f; color:#ff5252; cursor:pointer; border-radius:3px; font-size:11px">Void</button>
            <button onclick="window.posCheckout()" style="padding:10px; background:#2a4d2a; border:1px solid #4caf50; color:#4caf50; cursor:pointer; border-radius:3px; font-size:11px; font-weight:bold">Checkout</button>
          </div>
        </div>

        <div>
          <div style="border:1px solid #333; padding:15px; background:#1a1a1a; border-radius:3px; margin-bottom:15px">
            <strong style="display:block; margin-bottom:10px; font-size:12px">PAYMENT METHODS</strong>
            <button style="width:100%; padding:8px; background:#2a2a2a; border:1px solid #444; color:#fff; cursor:pointer; border-radius:3px; font-size:11px; margin-bottom:5px">💳 Card</button>
            <button style="width:100%; padding:8px; background:#2a2a2a; border:1px solid #444; color:#fff; cursor:pointer; border-radius:3px; font-size:11px; margin-bottom:5px">💰 Cash</button>
            <button style="width:100%; padding:8px; background:#2a2a2a; border:1px solid #444; color:#fff; cursor:pointer; border-radius:3px; font-size:11px">📱 Mobile</button>
          </div>

          <div style="border:1px solid #333; padding:15px; background:#1a1a1a; border-radius:3px">
            <strong style="display:block; margin-bottom:10px; font-size:12px">RECEIPTS</strong>
            <button onclick="window.posPrintReceipt()" style="width:100%; padding:8px; background:#2a2a2a; border:1px solid #444; color:#fff; cursor:pointer; border-radius:3px; font-size:11px; margin-bottom:5px">🖨️ Print</button>
            <button onclick="window.posEmailReceipt()" style="width:100%; padding:8px; background:#2a2a2a; border:1px solid #444; color:#fff; cursor:pointer; border-radius:3px; font-size:11px; margin-bottom:5px">✉️ Email</button>
            <button onclick="window.posSMSReceipt()" style="width:100%; padding:8px; background:#2a2a2a; border:1px solid #444; color:#fff; cursor:pointer; border-radius:3px; font-size:11px">📲 SMS</button>
          </div>
        </div>
      </div>
    </div>`;
  }

  function renderPrinterControl() {
    return `<div style="margin-bottom:30px">
      <h2 style="margin-bottom:15px">PRINTER CONTROL</h2>
      <div style="display:grid; grid-template-columns:repeat(2, 1fr); gap:20px">
        <div style="border:1px solid #333; padding:15px; background:#1a1a1a; border-radius:4px">
          <div style="margin-bottom:15px">
            <strong style="display:block; margin-bottom:8px; font-size:12px">STATUS</strong>
            <div style="padding:10px; background:#0d0d0d; border:1px solid #333; border-radius:3px; font-size:11px; color:#999">
              <div>Model: ${printerStatus.model}</div>
              <div>Status: <span style="color:#4caf50">${printerStatus.status}</span></div>
              <div>Temperature: ${printerStatus.temperature}°C</div>
              <div>Paper level: <span style="display:inline-block; width:50px; height:6px; background:#333; border-radius:3px; margin:0 5px; vertical-align:middle"><span style="display:inline-block; width:${printerStatus.paperLevel}%; height:100%; background:#4caf50; border-radius:3px"></span></span> ${printerStatus.paperLevel}%</div>
            </div>
          </div>

          <div style="display:grid; grid-template-columns:repeat(2, 1fr); gap:8px">
            <button style="padding:8px; background:#2a2a2a; border:1px solid #444; color:#fff; cursor:pointer; border-radius:3px; font-size:11px">🧪 Test print</button>
            <button style="padding:8px; background:#2a2a2a; border:1px solid #444; color:#fff; cursor:pointer; border-radius:3px; font-size:11px">🔧 Calibrate</button>
            <button style="padding:8px; background:#2a2a2a; border:1px solid #444; color:#fff; cursor:pointer; border-radius:3px; font-size:11px">⚠️ Paper warning</button>
            <button style="padding:8px; background:#2a2a2a; border:1px solid #444; color:#fff; cursor:pointer; border-radius:3px; font-size:11px">🧹 Clean</button>
          </div>
        </div>

        <div style="border:1px solid #333; padding:15px; background:#1a1a1a; border-radius:4px">
          <strong style="display:block; margin-bottom:10px; font-size:12px">MAINTENANCE LOG</strong>
          <div style="background:#0d0d0d; padding:10px; border-radius:3px; font-size:10px; color:#666; max-height:150px; overflow-y:auto">
            <div>Last maintenance: 2 Dec 10:30</div>
            <div>Paper changed: 1 Dec 14:15</div>
            <div>Calibration: 1 Dec 09:45</div>
            <div>Temperature check: 11 Dec 07:00</div>
          </div>
        </div>
      </div>
    </div>`;
  }

  function renderOpticalScanner() {
    return `<div style="margin-bottom:30px">
      <h2 style="margin-bottom:15px">OPTICAL SCANNER / BARCODE READER</h2>
      <div style="display:grid; grid-template-columns:2fr 1fr; gap:20px">
        <div style="border:1px solid #333; padding:15px; background:#1a1a1a; border-radius:4px">
          <strong style="display:block; margin-bottom:10px; font-size:12px">SCAN RESULTS</strong>
          <div style="background:#0d0d0d; padding:10px; border:1px solid #333; border-radius:3px; min-height:120px; color:#999; font-size:11px; font-family:monospace">
            <div style="margin-bottom:8px">Last 5 scans:</div>
            <div>› 2D-EAN: 4006381333931 (11 Dec 07:15)</div>
            <div>› Code128: POS-TX-00456 (11 Dec 07:12)</div>
            <div>› QR: https://avis.land/product/xyz (11 Dec 07:08)</div>
            <div>› Waiting for scan...</div>
          </div>
        </div>

        <div style="border:1px solid #333; padding:15px; background:#1a1a1a; border-radius:4px">
          <strong style="display:block; margin-bottom:8px; font-size:12px">SCANNER STATUS</strong>
          <div style="padding:10px; background:#0d0d0d; border:1px solid #333; border-radius:3px; font-size:10px; color:#999; margin-bottom:12px">
            <div>Model: ${opticalStatus.model}</div>
            <div>Status: <span style="color:#4caf50">${opticalStatus.status}</span></div>
            <div>Battery: ${opticalStatus.battery}%</div>
            <div style="display:inline-block; width:60px; height:4px; background:#333; border-radius:2px; margin:4px 0"><span style="display:inline-block; width:${opticalStatus.battery}%; height:100%; background:${opticalStatus.battery > 20 ? '#4caf50' : '#ff9800'}; border-radius:2px"></span></div>
          </div>
          <button style="width:100%; padding:8px; background:#2a2a2a; border:1px solid #444; color:#fff; cursor:pointer; border-radius:3px; font-size:11px">🔄 Rescan</button>
        </div>
      </div>
    </div>`;
  }

  function renderWatchdog() {
    const checks = [
      {name: 'POS terminal', status: 'ok', response: '45ms'},
      {name: 'Printer connectivity', status: 'ok', response: '78ms'},
      {name: 'Scanner connectivity', status: 'ok', response: '32ms'},
      {name: 'Network connection', status: 'ok', response: '12ms'},
      {name: 'Database sync', status: 'ok', response: '156ms'}
    ];

    return `<div style="margin-bottom:30px">
      <h2 style="margin-bottom:15px">WATCHDOG · SYSTEM MONITORING</h2>
      <div style="display:grid; gap:12px">
        ${checks.map(c => `
          <div style="display:flex; align-items:center; justify-content:space-between; padding:12px; background:#1a4d2e; border:1px solid #4caf50; border-radius:3px">
            <div style="display:flex; align-items:center; gap:10px">
              <span style="color:#4caf50; font-weight:bold">✓</span>
              <span style="font-size:12px">${c.name}</span>
            </div>
            <span style="font-size:10px; color:#999">${c.response}</span>
          </div>
        `).join('')}
      </div>

      <div style="margin-top:15px; padding:15px; background:#1a1a1a; border:1px solid #333; border-radius:4px; display:grid; grid-template-columns:repeat(3, 1fr); gap:12px">
        <div>
          <div style="font-size:11px; color:#999; margin-bottom:5px">SYSTEM STATUS</div>
          <div style="font-size:14px; color:#4caf50; font-weight:bold">HEALTHY</div>
        </div>
        <div>
          <div style="font-size:11px; color:#999; margin-bottom:5px">LAST CHECK</div>
          <div style="font-size:12px; color:#fff">${watchdog.lastCheck.toLocaleTimeString()}</div>
        </div>
        <div>
          <div style="font-size:11px; color:#999; margin-bottom:5px">ALERTS</div>
          <div style="font-size:14px; color:${watchdog.alerts > 0 ? '#ff9800' : '#4caf50'}; font-weight:bold">${watchdog.alerts}</div>
        </div>
      </div>

      <div style="margin-top:15px; display:grid; grid-template-columns:repeat(3, 1fr); gap:8px">
        <button onclick="window.posRunDiagnostics()" style="padding:8px; background:#2a2a2a; border:1px solid #444; color:#fff; cursor:pointer; border-radius:3px; font-size:11px">🔍 Run diagnostics</button>
        <button onclick="window.posRestart()" style="padding:8px; background:#2a2a2a; border:1px solid #444; color:#fff; cursor:pointer; border-radius:3px; font-size:11px">↻ Restart</button>
        <button onclick="window.posResetWatchdog()" style="padding:8px; background:#2a2a2a; border:1px solid #444; color:#fff; cursor:pointer; border-radius:3px; font-size:11px">🐕 Reset watchdog</button>
      </div>
    </div>`;
  }

  return {
    async render() {
      await initPOS();
      return `<div style="padding:20px">
        <h1 style="margin:0 0 10px 0; font-size:20px">AVIS POS MANAGEMENT</h1>
        <p style="margin:0 0 20px 0; color:#999; font-size:12px">Point of Sale terminal with optical scanner, printer, and system watchdog</p>

        ${renderStatusBar()}
        ${renderPOSTerminal()}
        ${renderPrinterControl()}
        ${renderOpticalScanner()}
        ${renderWatchdog()}
      </div>`;
    }
  };
}
