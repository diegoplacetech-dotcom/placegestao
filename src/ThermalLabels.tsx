import QRCode from "qrcode";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";

type OrderIdentity = { id: string; os_number: number };

export function orderIdentity(order: OrderIdentity) {
  return JSON.stringify({ app: "Placetech", type: "work_order", os_number: order.os_number, id: order.id });
}

function labelPhone(phone: string) {
  const digits = phone.replace(/\D/g, "");
  const local = digits.replace(/^55(?=\d{10,11}$)/, "");
  if (!local) return "Sem tel.";
  if (local.length < 10 || local.length > 11) return digits;
  return <>({local.slice(0, 2)})<br />{local.slice(2, -4)}-<br />{local.slice(-4)}</>;
}

export function printThermalLabels(order: OrderIdentity & { customer_phone: string }) {
  const { modules } = QRCode.create(orderIdentity(order), { errorCorrectionLevel: "M" });
  // Four clear modules surround the symbol. Draw contiguous runs to avoid seams.
  const size = modules.size + 8;
  let path = "";
  for (let y = 0; y < modules.size; y++) {
    for (let x = 0; x < modules.size;) {
      if (!modules.get(y, x)) { x++; continue; }
      const start = x;
      while (x < modules.size && modules.get(y, x)) x++;
      path += `M${start + 4} ${y + 4}h${x - start}v1H${start + 4}Z`;
    }
  }
  const host = document.createElement("div");
  host.className = "zebra-sheet";
  document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(<>
      <style>{"@page { size: 103mm 21mm; margin: 0; }"}</style>
      {[0, 1, 2].map((column) => <div className="zebra-label" key={column}>
        <svg viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" aria-label="Identificação da OS">
          <path fill="black" d={path} />
        </svg>
        <div>
          <strong>OS</strong>
          <b style={{ fontSize: String(order.os_number).length > 5 ? "6pt" : "9pt" }}>{String(order.os_number).padStart(3, "0")}</b>
          <span>{labelPhone(order.customer_phone || "")}</span>
        </div>
      </div>)}
    </>));
    window.print();
  } finally {
    root.unmount();
    host.remove();
  }
}
