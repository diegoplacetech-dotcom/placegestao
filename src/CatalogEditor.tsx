import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { Variant } from "./catalog-prices";
import { flushSync } from "react-dom";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useProductImageUrls } from "./ProductImages";
import { validateProductImage } from "./product-image";

export type CatalogFields = {
  catalog_visible: boolean; catalog_pix: number | null; catalog_installments: number;
  catalog_colors: string[]; catalog_sizes: number[]; catalog_images: string[];
  catalog_variants: Variant[];
};

export async function saveGallery(client:SupabaseClient,id:string,previous:string[],keep:string[],files:File[]) {
  const bucket=client.storage.from("product-images");
  const paths:string[]=[];
  for(const file of files) {
    const ext=file.type==="image/jpeg"?"jpg":file.type.split("/")[1];
    const path=id+"/"+crypto.randomUUID()+"."+ext;
    const {error}=await bucket.upload(path,file,{contentType:file.type});
    if(error) {
      if(paths.length) await bucket.remove(paths);
      throw Error("Falha ao enviar "+file.name+".");
    }
    paths.push(path);
  }
  const result=await client.from("products").update({catalog_images:[...keep,...paths]})
    .eq("id",id).eq("catalog_images","{"+previous.join(",")+"}").select("id").maybeSingle();
  if(result.error || !result.data) {
    if(!result.error && paths.length) await bucket.remove(paths);
    throw Error("Atualize o produto e confira a galeria antes de tentar novamente.");
  }
  const removed=previous.filter(path=>!keep.includes(path));
  if(removed.length && (await bucket.remove(removed)).error) throw Error("Fotos retiradas da galeria, mas a limpeza do armazenamento falhou.");
}

function Preview({file}:{file:File}) {
  const [url,setUrl]=useState("");
  useEffect(()=>{const src=URL.createObjectURL(file); setUrl(src); return ()=>URL.revokeObjectURL(src);},[file]);
  return url ? <img src={url} alt={file.name}/> : null;
}

function Options({name,selected,setSelected,choices,gb=false}:{
  name:string;selected:string[];setSelected:(values:string[])=>void;choices:string[];gb?:boolean;
}) {
  const [extra,setExtra]=useState<string[]>([]);
  const [text,setText]=useState("");
  const [error,setError]=useState("");
  const options=[...new Set([...choices,...selected,...extra])];
  if(gb) options.sort((a,b)=>Number(a)-Number(b));
  function add(){
    const clean=text.trim().replace(/\s+/g," ");
    if(!clean || (gb && !/^[1-9]\d{0,8}$/.test(clean))) {
      setError(gb?"Informe a capacidade em GB usando um número inteiro positivo.":"Informe a cor.");
      return;
    }
    const value=options.find(x=>x.toLowerCase()===clean.toLowerCase()) ?? clean;
    if(!options.includes(value)) setExtra([...extra,value]);
    if(!selected.includes(value)) setSelected([...selected,value]);
    setText("");setError("");
  }
  return <section className="form-section">
    <strong>{gb?"Armazenamento disponível":"Cores disponíveis"}</strong>
    <div className="catalog-pills">{options.map(x=><button key={x} type="button" aria-pressed={selected.includes(x)}
      onClick={()=>setSelected(selected.includes(x)?selected.filter(y=>y!==x):[...selected,x])}>{x}{gb?" GB":""}</button>)}</div>
    {selected.map(x=><input type="hidden" key={x} name={name} value={x}/>)}
    <div className="catalog-add"><input aria-label={gb?"Nova capacidade":"Nova cor"} placeholder={gb?"Capacidade em GB":"Nome da nova cor"} maxLength={gb?9:50}
      inputMode={gb?"numeric":"text"} value={text} onChange={e=>setText(e.target.value)}
      onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();add();}}}/>
      <button type="button" className="button secondary" onClick={add}>{gb?"+ Adicionar GB":"+ Cadastrar cor"}</button></div>
    {error && <span role="alert">{error}</span>}
  </section>;
}

export function CatalogEditor({enabled,product,products,client,files,children,saving}:{
  enabled:boolean;  product:CatalogFields|null;products:CatalogFields[];client:SupabaseClient;files:RefObject<File[]>;children:ReactNode;saving:boolean;
}) {
  const [visible,setVisible]=useState(product?.catalog_visible??false);
  const [colors,setColors]=useState(product?.catalog_colors??[]);
  const [sizes,setSizes]=useState(product?.catalog_sizes?.map(String)??[]);
  const [variable,setVariable]=useState(!!product?.catalog_variants?.length);
  const [rows,setRows]=useState(()=>(product?.catalog_variants?.length ? product.catalog_variants : [null])
    .map((value,key)=>({key,value})));
  const nextKey=useRef(rows.length);
  const pricing=variable && (colors.length>0 || sizes.length>0);
  function addRow(){
    setRows([...rows,{key:nextKey.current++,value:null}]);
  }
  const [tab,setTab]=useState(false);
  const [keep,setKeep]=useState(product?.catalog_images??[]);
  const [pending,setPending]=useState<File[]>([]);
  const [error,setError]=useState("");
  const photos=useMemo(()=>keep.map(path=>({id:path,name:path,image_path:path})),[keep]);
  const {urls}=useProductImageUrls(client,photos,tab);
  const top=useRef<HTMLDivElement>(null);
  useEffect(()=>{files.current=[];},[files]);
  function changeFiles(next:File[]){files.current=next;setPending(next);setError("");}
  function switchTab(next:boolean) {
    setTab(next);
    top.current?.closest("form")?.scrollTo({top:0});
  }
  if(!enabled) return <>{children}</>;
  return <>
    <div className="catalog-tabs" ref={top}>
      <label className="supplier-active"><input type="checkbox" name="catalog_visible" checked={visible} disabled={saving}
        onChange={e=>{setVisible(e.target.checked);switchTab(e.target.checked);}}/>Disponibilizar no catálogo online</label>
      {visible && <div className="catalog-pills">
        <button type="button" aria-pressed={!tab} onClick={()=>switchTab(false)}>Dados do produto</button>
        <button type="button" aria-pressed={tab} onClick={()=>switchTab(true)}>Catálogo online</button>
      </div>}
    </div>
    <div className="catalog-pane" hidden={tab} onInvalidCapture={()=>flushSync(()=>setTab(false))}>{children}</div>
    <div className="catalog-pane" hidden={!tab} onInvalidCapture={()=>flushSync(()=>setTab(true))}>
      <section className="form-section">
        <strong>Galeria · {keep.length+pending.length}/10</strong>
        <span>Adicione fotos além da imagem principal. JPEG, PNG ou WebP de até 5 MB cada.</span>
        <div className="catalog-thumbs">
          {keep.map((path,i)=><div key={path}><input type="hidden" name="catalog_images" value={path}/>
            {urls[path] && <img alt={"Foto "+(i+1)} src={urls[path]}/>}
            <button type="button" disabled={saving} onClick={()=>setKeep(keep.filter(x=>x!==path))}>Remover</button></div>)}
          {pending.map((file,i)=><div key={i}><Preview file={file}/><button type="button" disabled={saving} onClick={()=>changeFiles(pending.filter((_,j)=>j!==i))}>Remover</button></div>)}
        </div>
        <input type="file" aria-label="Adicionar fotos" multiple disabled={saving} accept="image/jpeg,image/png,image/webp" onChange={e=>{
          const next=[...pending,...Array.from(e.target.files??[])]; e.target.value="";
          const issue=next.map(validateProductImage).find(Boolean);
          if(issue || next.length+keep.length>10) setError(issue || "Selecione até 10 fotos adicionais.");
          else changeFiles(next);
        }}/>
        {error && <span role="alert">{error}</span>}
      </section>
      <Options name="catalog_colors" selected={colors} setSelected={setColors} choices={["Preto","Branco","Azul","Verde","Rosa","Prata","Dourado",...products.flatMap(p=>p.catalog_colors??[])]}/>
      <Options name="catalog_sizes" gb selected={sizes} setSelected={setSizes} choices={["32","64","128","256","512","1024",...products.flatMap(p=>p.catalog_sizes??[]).map(String)]}/>
      <section className="form-section">
        <strong>Condições de pagamento</strong>
        {(colors.length>0 || sizes.length>0) && <label className="supplier-active">
          <input type="checkbox" name="variant_mode" checked={variable} onChange={e=>setVariable(e.target.checked)} />
          Definir preços por armazenamento e cor
        </label>}
        {pricing && <>
          <span>Somente as combinações abaixo aparecerão no catálogo. Informe o total a prazo, incluindo os juros, se houver.</span>
          {rows.map(({key,value},index)=><div key={key} className="catalog-price-row">
            <div className="form-section-heading"><strong>Combinação {index+1}</strong>
              {rows.length>1 && <button className="text-button" type="button" onClick={()=>setRows(rows.filter(r=>r.key!==key))}>Remover</button>}
            </div>
            <div className="customer-grid">
              {sizes.length>0 && <label>Armazenamento<select required name="variant_size" defaultValue={value?.size||""}>
                <option value="">Selecione os GB</option>
                {sizes.map(n=><option key={n} value={n}>{n} GB</option>)}
              </select></label>}
              {colors.length>0 && <label>Cor<select required name="variant_color" defaultValue={value?.color??""}>
                <option value="">Selecione a cor</option>
                {colors.map(c=><option key={c}>{c}</option>)}
              </select></label>}
              <label>À vista no Pix (R$)<input required type="number" name="variant_pix" min="0.01" step="0.01" defaultValue={value?.pix??""}/></label>
              <label>Total a prazo no cartão (R$)<input required type="number" name="variant_card" min="0.01" step="0.01" defaultValue={value?.card??""}/></label>
            </div>
          </div>)}
          <button type="button" className="button secondary" disabled={rows.length>=Math.max(1,sizes.length)*Math.max(1,colors.length)} onClick={addRow}>+ Adicionar combinação</button>
        </>}
        <div className="customer-grid">
          {!pricing && <label>Preço no Pix (R$)<input name="catalog_pix" type="number" min="0.01" step="0.01" defaultValue={product?.catalog_pix??""} placeholder="Mesmo preço de venda"/></label>}
          <label>Parcelas no cartão<select name="catalog_installments" defaultValue={product?.catalog_installments??1}>
            {Array.from({length:24},(_,i)=><option key={i} value={i+1}>{i+1}×</option>)}
          </select></label>
        </div>
        <span>{pricing ? "O número de parcelas vale para todas as combinações. O preço de venda do cadastro continua valendo no PDV." : "O preço de venda vale para todas as combinações."} Sem estoque, o produto aceita encomendas.</span>
        <button className="button secondary" type="button" onClick={()=>switchTab(false)}>Voltar aos dados do produto</button>
      </section>
    </div>
  </>;
}
