// Test entry: mounts the real MonitorPanel and a real gridified table on one page.
import '../shelldeck/src/renderer/theme.css';
import '../shelldeck/src/renderer/base.css';
import '../shelldeck/src/renderer/app.css';
import '../shelldeck/src/renderer/tree.css';
import { MonitorPanel } from '../shelldeck/src/renderer/monitorPanel';
import { autoGrid } from '../shelldeck/src/renderer/gridTable';

const w = window as any;
const panel = new MonitorPanel(() => true, document.createTextNode('监控'));
const slot = document.createElement('div');
slot.style.cssText = 'position:fixed;left:0;top:0;width:400px;height:640px;display:flex;flex-direction:column;background:var(--bg)';
slot.append(panel.el);
document.body.append(slot);
// A data grid to drag, rebuilt every 3 s like live data, inside an autoGrid root.
const root = document.createElement('div');
root.style.cssText = 'position:fixed;left:420px;top:0;width:560px;height:300px;overflow:auto;background:var(--bg)';
document.body.append(root);
autoGrid(root);
w.__rebuildGrid = (n: number) => {
  root.innerHTML = `<table data-grid-key="t-drag"><tr><th>时间</th><th>连接</th><th>内容</th></tr>${Array.from({ length: 6 }, (_, i) => `<tr><td>11:${10 + i}</td><td>app-0${i}</td><td>tail -f /var/log/app.log ${n}</td></tr>`).join('')}</table>`;
};
w.__panel = panel;
w.__ready = true;
