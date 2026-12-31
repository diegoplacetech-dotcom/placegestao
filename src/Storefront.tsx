import { useEffect, useMemo, useRef, useState } from "react";
import { selectedPrice, type Variant } from "./catalog-prices";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useProductImageUrls } from "./ProductImages";
import { whatsappNumber } from "./part-report";
import "./storefront.css";

type Line = { id:string; color:string; size:number; qty:number };
type Item = { id: string; name: string; category: string; brand: string | null; model: string | null;
  variants?:Variant[];
  colors:string[]; sizes:number[]; images:string[];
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
  const [cart,setCart] = useState<Line[]>([]);
  const details = useRef<HTMLDialogElement>(null);
  const [item,setItem] = useState<Item|null>(null);
  const [photo,setPhoto] = useState(0);
  const [color,setColor] = useState("");
  const [size,setSize] = useState(0);
  const [warning,setWarning] = useState("");
  const [busy,setBusy] = useState(false);
  const [method,setMethod] = useState<"pix"|"card">("pix");
  const dialog = useRef<HTMLDialogElement>(null);
  const items = data?.products ?? empty;
  const imageRows = useMemo(()=>items.flatMap(p=>[p,...(p.images??[]).map(path=>({...p,image_path:path}))]),[items]);
  const images = useProductImageUrls(supabase,imageRows,!!data);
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
  const price=item && selectedPrice(item,color,size);
  const choices=item?.variants??[];
  const sizes=choices.length ? [...new Set(choices.map(v=>v.size).filter(Boolean))].sort((a,b)=>a-b) : item?.sizes??[];
  const colors=choices.length ? [...new Set(choices.filter(v=>!size||v.size===size).map(v=>v.color).filter(Boolean))] : item?.colors??[];
  const selected=cart.flatMap((line,index)=>{
    const product=items.find(x=>x.id===line.id);
    const p=product && selectedPrice(product,line.color,line.size);
    return p ? [{...line,p,index}] : [];
  });
  const count=selected.reduce((sum,line)=>sum+line.qty,0);
  const total=selected.reduce((sum,line)=>sum+cents(line.p[method])*line.qty,0);
  const visible = items.filter(p=>(!category || category===p.category) &&
    searchKey([p.name,p.brand,p.model,p.category].join(" ")).includes(searchKey(query.trim())));
  function paths(p:Item) {return [p.image_path,...(p.images??[])].filter((x):x is string=>!!x);}
  function openItem(p:Item){
    setItem(p);setPhoto(0);setColor("");setSize(0);
    details.current?.showModal();
    details.current?.scrollTo(0,0);
  }
  function add(p:Item,chosenColor="",chosenSize=0) {
    setWarning("");
    setCart(prev=>{
      const line=prev.find(x=>x.id===p.id && x.color===chosenColor && x.size===chosenSize);
      return line ? prev.map(x=>x===line?{...x,qty:x.qty+1}:x) :
        [...prev,{id:p.id,color:chosenColor,size:chosenSize,qty:1}];
    });
    details.current?.close();
    dialog.current?.showModal();
  }
  function change(index:number,delta:number){
    setWarning("");
    setCart(prev=>prev.map((x,i)=>i===index?{...x,qty:x.qty+delta}:x).filter(x=>x.qty>0));
  }
  function variation(line:Line){return [line.color,line.size?line.size+" GB":""].filter(Boolean).join(" · ");}
  async function checkout() {
    if (!phone || !count || busy) return;
    setBusy(true);
    setWarning("");
    try {
      const {data:fresh,error} = await supabase.rpc("storefront_catalog");
      if (error || !fresh) throw Error();
      const latest = fresh as Catalog;
      const valid=cart.filter(line=>{
        const p=latest.products.find(x=>x.id===line.id);
        return p && selectedPrice(p,line.color,line.size);
      });
      if (valid.length!==cart.length || latest.phone !== data?.phone || selected.some(({p,color,size})=>{
        const product=latest.products.find(x=>x.id===p.id);
        const next=product && selectedPrice(product,color,size);
        return !next || next.pix!==p.pix || next.card!==p.card || next.installments!==p.installments ||
          next.name!==p.name || next.available!==p.available;
      })) {
        setData(latest);
        setCart(valid);
        setWarning("O catálogo mudou. Confira os valores e selecione novamente as opções removidas.");
        return;
      }
      const orders = new Set<string>();
      for(const id of new Set(selected.map(x=>x.id))) {
        const quantity=selected.reduce((n,x)=>x.id===id?n+x.qty:n,0);
        const check=await supabase.rpc("catalog_is_preorder",{product_id:id,quantity});
        if(check.error || check.data===null) throw Error();
        if(check.data) orders.add(id);
      }
      const message = ["Olá! Gostaria de confirmar este pedido:",...selected.map(line=>
        line.qty+" × "+[line.p.name,line.p.brand,line.p.model,variation(line)].filter(Boolean).join(" ")+
        (orders.has(line.id)?" (sob encomenda)":"")+" — "+money(cents(line.p[method])*line.qty)+
        (method==="card" ? " ("+cardTerms(line.p)+" por unidade)" : "")),
        "Total no "+(method==="pix"?"Pix":"cartão")+": "+money(total)].join("\n");
      window.location.assign("https://wa.me/"+phone+"?text="+encodeURIComponent(message));
    } catch { setWarning("Não foi possível conferir o pedido. Tente novamente."); }
    finally { setBusy(false); }
  }
  return <main className="store">
    <header><img src={data.logo || "/placetech-symbol.jpeg"} alt="" /><strong>{data.company || "Placetech"}</strong>
      <button className="store-primary" onClick={()=>dialog.current?.showModal()}>Carrinho ({count})</button>
    </header>
    <div className="store-search"><h1>Catálogo</h1>
      <input type="search" aria-label="Buscar produtos" placeholder="Buscar produto, marca ou modelo" value={query} onChange={e=>setQuery(e.target.value)} />
    </div>
    <nav aria-label="Categorias">{["",...Array.from(new Set(items.map(p=>p.category).filter(Boolean))).sort()].map(c=>
      <button key={c} aria-pressed={category===c} onClick={()=>setCategory(c)}>{c || "Todos"}</button>)}</nav>
    {!visible.length && <p>{items.length ? "Nenhum produto encontrado com esses filtros." : "Nenhum produto publicado no momento."}</p>}
    <div className="store-grid">{visible.map(p=>{
      const url=images.urls[paths(p)[0]];
      const options=!!(p.colors?.length || p.sizes?.length);
      return <article key={p.id}>
        <button type="button" className="store-open" onClick={()=>openItem(p)}>
          <span className="store-image">{url ? <img loading="lazy" src={url} alt=""/> : <span>{p.category || "Sem foto"}</span>}</span>
          <small>{[p.brand,p.model].filter(Boolean).join(" · ") || p.category}</small>
          <strong>{p.name}</strong>
          <span>Ver detalhes →</span>
        </button>
        {!p.available && <small className="store-order">Sob encomenda</small>}
        {p.variants?.length ? <>
          <div className="store-price">A partir de <strong>{money(Math.min(...p.variants.map(v=>cents(v.pix))))}</strong> no Pix</div>
          <p>Consulte as condições de cada opção</p>
        </> : <>
          <div className="store-price"><strong>{money(cents(p.pix))}</strong> no Pix</div>
          <p>{cardTerms(p)}</p>
        </>}
        <button className="store-primary" onClick={()=>options?openItem(p):add(p)}>{options?"Escolher opções":"Adicionar ao carrinho"}</button>
      </article>;
    })}</div>
    <dialog ref={details} className="store-details" aria-label="Detalhes do produto">
      {item && <>
        <div className="store-row"><h2>{item.name}</h2><button aria-label="Fechar produto" onClick={()=>details.current?.close()}>×</button></div>
        <p>{[item.category,item.brand,item.model].filter(Boolean).join(" · ")}</p>
        {paths(item).length>0 && <>
          <div className="store-image"><img alt={item.name} src={images.urls[paths(item)[photo]]}/></div>
          {paths(item).length>1 && <div className="catalog-thumbs">{paths(item).map((path,i)=>
            <button key={path} aria-label={"Foto "+(i+1)} aria-pressed={photo===i} onClick={()=>setPhoto(i)}><img alt="" src={images.urls[path]}/></button>)}</div>}
        </>}
        {!item.available && <p className="store-order">Sob encomenda · confirme o prazo pelo WhatsApp.</p>}
        {sizes.length>0 && <fieldset><legend>Armazenamento</legend><div className="catalog-pills">{sizes.map(n=>
          <button key={n} aria-pressed={size===n} onClick={()=>{
            setSize(n);
            if(choices.length && !choices.some(v=>v.size===n && v.color===color)) setColor("");
          }}>{n} GB</button>)}</div></fieldset>}
        {colors.length>0 && <fieldset><legend>Cor</legend><div className="catalog-pills">{colors.map(c=>
          <button key={c} disabled={!!choices.length && !!sizes.length && !size} aria-pressed={color===c} onClick={()=>setColor(c)}>{c}</button>)}</div></fieldset>}
        <div aria-live="polite">{price || !choices.length ? <>
          <div className="store-price"><strong>{money(cents((price??item).pix))}</strong> à vista no Pix</div>
          <p>{cardTerms(price??item)}</p>
        </> : <p>{sizes.length && !size ? "Selecione o armazenamento para ver os preços." : "Selecione a cor para ver os preços."}</p>}</div>
        <button className="store-primary" disabled={!price} onClick={()=>add(item,color,size)}>Adicionar ao carrinho</button>
      </>}
    </dialog>
    <dialog ref={dialog} aria-label="Seu carrinho">
      <div className="store-row"><h2>Seu carrinho</h2><button disabled={busy} aria-label="Fechar" onClick={()=>dialog.current?.close()}>×</button></div>
      {!count && <p>Seu carrinho está vazio.</p>}
      {selected.map(line=><div className="store-row" key={line.index}>
        <div><strong>{line.p.name}</strong><p>{variation(line)}</p>
          {!line.p.available && <small className="store-order">Sob encomenda</small>}
          <p>{money(cents(line.p[method])*line.qty)}</p>
          {method==="card" && <small>{cardTerms(line.p)} por unidade</small>}</div>
        <div className="store-qty">
          <button disabled={busy} aria-label={"Diminuir "+line.p.name} onClick={()=>change(line.index,-1)}>−</button>
          <strong>{line.qty}</strong>
          <button disabled={busy} aria-label={"Aumentar "+line.p.name} onClick={()=>change(line.index,1)}>+</button>
        </div>
      </div>)}
      {count>0 && <>
        <label>Pagamento<select value={method} disabled={busy} onChange={e=>setMethod(e.target.value as "pix"|"card")}>
          <option value="pix">Pix</option><option value="card">Cartão</option>
        </select></label>
        <div className="store-row"><strong>Total</strong><strong>{money(total)}</strong></div>
        <p>O pedido será confirmado pela loja no WhatsApp. Nenhum pagamento é feito aqui.</p>
        <button className="store-primary" disabled={!phone || busy} onClick={()=>void checkout()}>
          {busy ? "Conferindo estoque…" : "Enviar pedido pelo WhatsApp"}</button>
        {!phone && <p role="alert">WhatsApp da loja indisponível.</p>}
      </>}
      {warning && <p role="alert">{warning}</p>}
    </dialog>
  </main>;
}
