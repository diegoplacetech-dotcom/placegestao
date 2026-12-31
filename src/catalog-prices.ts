export type Variant = {size:number; color:string; pix:number; card:number};
type Product = {variants?:Variant[]; colors:string[]; sizes:number[]; pix:number; card:number};

export function selectedPrice<T extends Product>(p:T,color:string,size:number):T|null {
  if(p.variants?.length) {
    const price=p.variants.find(v=>v.color===color && v.size===size);
    return price ? {...p,pix:price.pix,card:price.card} : null;
  }
  return (p.colors?.length?p.colors.includes(color):!color) &&
    (p.sizes?.length?p.sizes.includes(size):!size) ? p : null;
}

export function readVariants(form:FormData) {
  if(!form.has("variant_mode")) return [];
  const colors=form.getAll("variant_color");
  const sizes=form.getAll("variant_size");
  const cards=form.getAll("variant_card");
  return form.getAll("variant_pix").map((amount,i)=>({
    color:String(colors[i]??""), size:Number(sizes[i]), pix:Number(amount), card:Number(cards[i])
  }));
}

export function priceIssue(rows:Variant[], installments:number) {
  const keys=new Set<string>();
  for(const [i,v] of rows.entries()) {
    const key=JSON.stringify([v.size,v.color]);
    if(keys.has(key)) return "Combinação repetida na linha "+(i+1)+". Escolha outra cor ou capacidade.";
    keys.add(key);
    if(!(v.pix>0 && v.card>=v.pix && Math.round(v.card*100)>=installments))
      return "Confira os preços da linha "+(i+1)+". O total a prazo deve cobrir o valor à vista e permitir pelo menos R$ 0,01 por parcela.";
  }
  return "";
}
