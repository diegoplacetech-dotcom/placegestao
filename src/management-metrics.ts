export type Row={day:string;kind:string;amount:number;planned:number;missing:number;estimated:number;category:string;n:number};
export const iso=(d:Date)=>d.toISOString().slice(0,10);
export const shift=(day:string,n:number)=>iso(new Date(Date.parse(day)+n*86400000));
export function month(day:string,offset=0){
 const d=new Date(day.slice(0,7)+"-01");
 d.setUTCMonth(d.getUTCMonth()+offset);
 const start=iso(d);
 d.setUTCMonth(d.getUTCMonth()+1);
 return [start,shift(iso(d),-1)];
}
export function summary(rows:Row[]){
 const sum=(kind:string)=>rows.reduce((v,r)=>v+(r.kind===kind?Math.round(r.amount*100):0),0)/100;
 const revenue=sum("pdv")+sum("os"), margin=revenue-sum("goods")-sum("variable");
 const costs=sum("fixed")+sum("recurring");
 const planned=rows.filter(r=>["fixed","recurring"].includes(r.kind)).reduce((v,r)=>v+Math.round(r.planned*100),0)/100;
 const missing=rows.some(r=>r.missing>0),unknown=sum("unknown");
 const complete=!missing && !unknown;
 const target=complete && margin>0 && revenue>0 && costs>0?costs*revenue/margin:null;
 return {sum,revenue,margin,costs,planned,missing,unknown,complete,target,
 estimated:rows.some(r=>r.estimated>0),cash:sum("in")-sum("out"),profit:margin-costs,
 coverage:complete && costs>0?100*margin/costs:null};
}
