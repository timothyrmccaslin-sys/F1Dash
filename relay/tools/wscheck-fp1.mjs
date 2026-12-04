
import WebSocket from 'ws';
const ws=new WebSocket('wss://f1dash-live.timothymccaslin.workers.dev/ws',{headers:{Origin:'https://timothyrmccaslin-sys.github.io'}});
const counts={};const samples={};let first=null,errs=[],n=0,bytes=0;
ws.on('open',()=>console.log('open'));
ws.on('error',e=>errs.push(String(e)));
ws.on('close',(c,r)=>console.log('close',c,String(r)));
ws.on('message',d=>{n++;bytes+=d.length;let m;try{m=JSON.parse(d)}catch(e){errs.push('badjson '+String(d).slice(0,100));return}
 if(!first)first=String(d).slice(0,600);
 const t=m.type||m.topic||m.t||(m.R?'R':Object.keys(m).join(','));counts[t]=(counts[t]||0)+1;
 if(!samples[t])samples[t]=String(d).slice(0,400);
 if(m.topics) for(const k of Object.keys(m.topics)){counts['snap:'+k]=1}
});
setTimeout(()=>{console.log(JSON.stringify({n,bytes,counts,errs},null,1));console.log('FIRST',first);for(const [k,v] of Object.entries(samples))console.log('--',k,v);ws.close();process.exit(0)},90000);
