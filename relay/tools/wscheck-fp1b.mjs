
import WebSocket from 'ws';
const ws=new WebSocket('wss://f1dash-live.timothymccaslin.workers.dev/ws',{headers:{Origin:'https://timothyrmccaslin-sys.github.io'}});
const c={};let snapKeys=[];let snap;
ws.on('message',d=>{const m=JSON.parse(d);if(m.type==='snap'){snap=m.state;snapKeys=Object.keys(m.state)}
 if(m.type==='d')for(const [t] of m.items)c[t]=(c[t]||0)+1;});
setTimeout(()=>{console.log('snapKeys',snapKeys.join(','));console.log('d topics',JSON.stringify(c));
 const s=snap||{};console.log('TrackStatus',JSON.stringify(s.TrackStatus));console.log('SessionStatus',JSON.stringify(s.SessionStatus));
 console.log('Weather',JSON.stringify(s.WeatherData));console.log('drivers',Object.keys(s.DriverList||{}).length);
 const rc=s.RaceControlMessages?.Messages;console.log('RC',JSON.stringify(Array.isArray(rc)?rc.slice(-3):rc).slice(0,600));
 const tl=s.TimingData?.Lines||{};const ks=Object.keys(tl);console.log('timing lines',ks.length, JSON.stringify(Object.fromEntries(ks.slice(0,3).map(k=>[k,{P:tl[k].Position,G:tl[k].GapToLeader,TA:tl[k].TimeDiffToFastest,BL:tl[k].BestLapTime?.Value,N:tl[k].NumberOfLaps,pit:tl[k].InPit}]))));
 console.log('SessionInfo',JSON.stringify(s.SessionInfo).slice(0,400));process.exit(0)},40000);
