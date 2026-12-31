import { useEffect, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useProductImageUrls } from "./ProductImages";
import { whatsappNumber } from "./part-report";
import "./storefront.css";

type Settings = { catalog_visible: boolean; catalog_pix: number | null; catalog_installments: number };
type Item = { id: string; name: string; category: string; brand: string | null; model: string | null;
  card: number; pix: number; installments: number; available: boolean; image_path: string | null };
type Catalog = { company: string | null; logo: string | null; phone: string | null; products: Item[] };
const money = (cents: number) => (cents / 100).toLocaleString("pt-BR", {style:"currency", currency:"BRL"});
const cents = (price: number) => Math.round(price * 100);
const searchKey = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
const empty: Item[] = [];

function cardTerms(item: Item) {
  const total = cents(item.card);
  const n = item.installments;
  if (n === 1) return money(total) + " no cartão";
  const base = Math.floor(total / n);
  const extra = total % n;
  return money(total) + " no cartão · " + (extra
    ? extra + "× " + money(base + 1) + " + " + (n-extra) + "× " + money(base)
    : n + "× de " + money(base));
}

export function CatalogSettings({product}:{product: Settings | null}) {
  const [visible,setVisible] = useState(product?.catalog_visible ?? false);
  return <section className="form-section">
    <label className="supplier-active"><input type="checkbox" name="catalog_visible" checked={visible}
      onChange={e => setVisible(e.target.checked)} />Disponibilizar no catálogo online</label>
    <div hidden={!visible}><div className="customer-grid">
      <label>Preço no Pix (R$)<input name="catalog_pix" type="number" min="0.01" step="0.01"
        defaultValue={product?.catalog_pix ?? ""} placeholder="Mesmo preço de venda" /></label>
      <label>Parcelas no cartão<select name="catalog_installments" defaultValue={product?.catalog_installments ?? 1}>
        {Array.from({length:24},(_,i)=><option key={i} value={i+1}>{i+1}×</option>)}
      </select></label>
    </div><p className="catalog-note">O total no cartão é o preço de venda. A foto e as condições ficam públicas. Sem estoque, o produto aparece como indisponível.</p></div>
  </section>;
}

export function CatalogLink({count,supabase}:{count:number;supabase:SupabaseClient | null}) {
  const [phone,setPhone] = useState<string | undefined>();
  useEffect(()=>{
    let active=true;
    if (supabase) void supabase.from("company_establishments").select("phone").eq("kind","headquarters").maybeSingle()
      .then(({data})=>{ if (active) setPhone(data?.phone || ""); });
    return ()=>{active=false;};
  },[supabase]);
  const link = window.location.origin + window.location.pathname + "?catalogo";
  const [status,setStatus] = useState("");
  return <div className="catalog-tools">
    <strong>Catálogo online · {count} {count === 1 ? "produto" : "produtos"}</strong>
    <a href={link} target="_blank" rel="noopener noreferrer">Ver catálogo ↗</a>
    <button className="button secondary" onClick={async () => {
      try { await navigator.clipboard.writeText(link); setStatus("Link copiado"); }
      catch { setStatus(link); }
    }}>Copiar link</button>
    <a className="button primary" target="_blank" rel="noopener noreferrer"
      href={"https://wa.me/?text="+encodeURIComponent("Confira nosso catálogo de produtos e preços: "+link)}>Compartilhar no WhatsApp</a>
    <span role="status">{status}</span>
    {phone !== undefined && <small style={{flexBasis:"100%"}}>{whatsappNumber(phone)
      ? "WhatsApp público da matriz para pedidos: " + phone
      : "Confira o telefone da matriz em Configurações. Sem um número válido com DDD, o cliente não consegue enviar pedidos."}</small>}
  </div>;
}

export function Storefront({supabase}:{supabase: SupabaseClient}) {
  const [data,setData] = useState<Catalog | null>(null);
  const [failed,setFailed] = useState(false);
  const [query,setQuery] = useState("");
  const [category,setCategory] = useState("");
  const [cart,setCart] = useState<Record<string,number>>({});
  const [warning,setWarning] = useState("");
  const [busy,setBusy] = useState(false);
  const [method,setMethod] = useState<"pix"|"card">("pix");
  const dialog = useRef<HTMLDialogElement>(null);
  const items = data?.products ?? empty;
  const images = useProductImageUrls(supabase,items,!!data);
  useEffect(() => {
    let active = true;
    void supabase.rpc("storefront_catalog").then(({data,error})=>{
      if (!active) return;
      if (error || !data) setFailed(true);
      else { setData(data); document.title = "Catálogo · " + (data.company || "Placetech"); }
    });
    return () => { active=false; };
  },[supabase]);
  if (!data) return <main className="store">{failed ? <>Não foi possível abrir o catálogo. <button onClick={()=>location.reload()}>Tentar novamente</button></> : "Carregando catálogo…"}</main>;
  const phone = whatsappNumber(data.phone ?? "");
  const selected = items.filter(p=>cart[p.id]>0);
  const count = selected.reduce((sum,p)=>sum+cart[p.id],0);
  const total = selected.reduce((sum,p)=>sum+cents(p[method])*cart[p.id],0);
  const visible = items.filter(p=>(!category || category===p.category) &&
    searchKey([p.name,p.brand,p.model,p.category].join(" ")).includes(searchKey(query.trim())));
  function change(item:Item,delta:number) {
    setWarning("");
    setCart(prev=>({...prev,[item.id]:Math.max(0,(prev[item.id]||0)+delta)}));
  }
  function quantity(item:Item) {
    return <div className="store-qty">
      <button disabled={busy} aria-label={"Diminuir "+item.name} onClick={()=>change(item,-1)}>−</button>
      <strong>{cart[item.id]}</strong>
      <button disabled={busy || !item.available} aria-label={"Aumentar "+item.name} onClick={()=>change(item,1)}>+</button>
    </div>;
  }
  async function checkout() {
    if (!phone || !count || busy) return;
    setBusy(true);
    setWarning("");
    try {
      const {data:fresh,error} = await supabase.rpc("storefront_catalog");
      if (error || !fresh) throw Error();
      const latest = fresh as Catalog;
      if (latest.phone !== data?.phone || selected.some(p=>{
        const next = latest.products.find(x=>x.id===p.id);
        return !next?.available || next.pix!==p.pix || next.card!==p.card || next.installments!==p.installments || next.name!==p.name;
      })) {
        setData(latest);
        setWarning("O catálogo mudou. Confira novamente os produtos, preços e disponibilidade.");
        return;
      }
      for (const item of selected) {
        const check = await supabase.rpc("catalog_quantity_available",{product_id:item.id,quantity:cart[item.id]});
        if (check.error) throw Error();
        if (!check.data) { setWarning("Quantidade indisponível para "+item.name+". Reduza a quantidade ou remova o item."); return; }
      }
      const message = ["Olá! Gostaria de confirmar este pedido:",...selected.map(p=>
        cart[p.id]+" × "+[p.name,p.brand,p.model].filter(Boolean).join(" ")+" — "+money(cents(p[method])*cart[p.id])+
        (method==="card" ? " ("+cardTerms(p)+" por unidade)" : "")),
        "Total no "+(method==="pix"?"Pix":"cartão")+": "+money(total)].join("\n");
      window.location.assign("https://wa.me/"+phone+"?text="+encodeURIComponent(message));
    } catch { setWarning("Não foi possível conferir o estoque. Tente novamente."); }
    finally { setBusy(false); }
  }
  return <main className="store">
    <header>{data.logo && <img src={data.logo} alt="" />}<strong>{data.company || "Placetech"}</strong>
      <button className="store-primary" onClick={()=>dialog.current?.showModal()}>Carrinho ({count})</button>
    </header>
    <div className="store-search"><h1>Catálogo</h1>
      <input type="search" aria-label="Buscar produtos" placeholder="Buscar produto, marca ou modelo" value={query} onChange={e=>setQuery(e.target.value)} />
    </div>
    <nav aria-label="Categorias">{["",...Array.from(new Set(items.map(p=>p.category).filter(Boolean))).sort()].map(c=>
      <button key={c} aria-pressed={category===c} onClick={()=>setCategory(c)}>{c || "Todos"}</button>)}</nav>
    {!visible.length && <p>{items.length ? "Nenhum produto encontrado com esses filtros." : "Nenhum produto publicado no momento."}</p>}
    <div className="store-grid">{visible.map(p=>{
      const url=p.image_path && images.urls[p.image_path];
      return <article key={p.id}>
        <div className="store-image">{url ? <img loading="lazy" src={url} alt={p.name} /> : <span>{p.category || "Sem foto"}</span>}</div>
        <small>{[p.brand,p.model].filter(Boolean).join(" · ") || p.category}</small>
        <h2>{p.name}</h2>
        <div className="store-price"><strong>{money(cents(p.pix))}</strong> no Pix</div>
        <p>{cardTerms(p)}</p>
        {!p.available ? <button disabled>Indisponível</button> : cart[p.id] ? quantity(p) :
          <button className="store-primary" onClick={()=>change(p,1)}>Adicionar ao carrinho</button>}
      </article>;
    })}</div>
    <dialog ref={dialog} aria-label="Seu carrinho">
      <div className="store-row"><h2>Seu carrinho</h2><button aria-label="Fechar" onClick={()=>dialog.current?.close()}>×</button></div>
      {!count && <p>Seu carrinho está vazio.</p>}
      {selected.map(p=><div className="store-row" key={p.id}>
        <div><strong>{p.name}</strong><p>{p.available ? money(cents(p[method])*cart[p.id]) : "Indisponível"}</p>
          {method==="card" && <small>{cardTerms(p)} por unidade</small>}</div>{quantity(p)}
      </div>)}
      {count>0 && <>
        <label>Pagamento<select value={method} disabled={busy} onChange={e=>setMethod(e.target.value as "pix"|"card")}>
          <option value="pix">Pix</option><option value="card">Cartão</option>
        </select></label>
        <div className="store-row"><strong>Total</strong><strong>{money(total)}</strong></div>
        <p>O pedido será confirmado pela loja no WhatsApp. Nenhum pagamento é feito aqui.</p>
        <button className="store-primary" disabled={!phone || busy || selected.some(p=>!p.available)} onClick={()=>void checkout()}>
          {busy ? "Conferindo estoque…" : "Enviar pedido pelo WhatsApp"}</button>
        {!phone && <p role="alert">WhatsApp da loja indisponível.</p>}
      </>}
      {warning && <p role="alert">{warning}</p>}
    </dialog>
  </main>;
}
