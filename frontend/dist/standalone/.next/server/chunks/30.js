"use strict";exports.id=30,exports.ids=[30],exports.modules={28627:(e,t,a)=>{function i(e,t){e.accDescr&&t.setAccDescription?.(e.accDescr),e.accTitle&&t.setAccTitle?.(e.accTitle),e.title&&t.setDiagramTitle?.(e.title)}a.d(t,{A:()=>i}),(0,a(53070).e)(i,"populateCommonDb")},20030:(e,t,a)=>{a.d(t,{diagram:()=>k});var i=a(28627),l=a(86400),r=a(94130),s=a(40810),n=a(18509),o=a(53070),c=a(53118),d=a(33866),p=s.vZ.pie,h={sections:new Map,showData:!1,config:p},g=h.sections,u=h.showData,f=structuredClone(p),m=(0,o.e)(()=>structuredClone(f),"getConfig"),x=(0,o.e)(()=>{g=new Map,u=h.showData,(0,s.ZH)()},"clear"),$=(0,o.e)(({label:e,value:t})=>{if(t<0)throw Error(`"${e}" has invalid value: ${t}. Negative values are not allowed in pie charts. All slice values must be >= 0.`);g.has(e)||(g.set(e,t),n.c.debug(`added new section: ${e}, with value: ${t}`))},"addSection"),w=(0,o.e)(()=>g,"getSections"),S=(0,o.e)(e=>{u=e},"setShowData"),v=(0,o.e)(()=>u,"getShowData"),y={getConfig:m,clear:x,setDiagramTitle:s.g2,getDiagramTitle:s.Kr,setAccTitle:s.GN,getAccTitle:s.eu,setAccDescription:s.U$,getAccDescription:s.Mx,addSection:$,getSections:w,setShowData:S,getShowData:v},b=(0,o.e)((e,t)=>{(0,i.A)(e,t),t.setShowData(e.showData),e.sections.map(t.addSection)},"populateDb"),T={parse:(0,o.e)(async e=>{let t=await (0,c.Qc)("pie",e);n.c.debug(t),b(t,y)},"parse")},C=(0,o.e)(e=>`
  .pieCircle{
    stroke: ${e.pieStrokeColor};
    stroke-width : ${e.pieStrokeWidth};
    opacity : ${e.pieOpacity};
  }
  .pieCircle.highlighted{
    scale: 1.05;
    opacity: 1;
  }
  .pieCircle.highlightedOnHover:hover{
    transition-duration: 250ms;
    scale: 1.05;
    opacity: 1;
  }
  .pieOuterCircle{
    stroke: ${e.pieOuterStrokeColor};
    stroke-width: ${e.pieOuterStrokeWidth};
    fill: none;
  }
  .pieTitleText {
    text-anchor: middle;
    font-size: ${e.pieTitleTextSize};
    fill: ${e.pieTitleTextColor};
    font-family: ${e.fontFamily};
  }
  .slice {
    font-family: ${e.fontFamily};
    fill: ${e.pieSectionTextColor};
    font-size:${e.pieSectionTextSize};
    // fill: white;
  }
  .legend text {
    fill: ${e.pieLegendTextColor};
    font-family: ${e.fontFamily};
    font-size: ${e.pieLegendTextSize};
  }
`,"getStyles"),D=(0,o.e)(e=>{let t=[...e.values()].reduce((e,t)=>e+t,0),a=[...e.entries()].map(([e,t])=>({label:e,value:t})).filter(e=>e.value/t*100>=1);return(0,d.ve8)().value(e=>e.value).sort(null)(a)},"createPieArcs"),k={parser:T,db:y,renderer:{draw:(0,o.e)((e,t,a,i)=>{n.c.debug("rendering pie chart\n"+e);let o=i.db,c=(0,s.nV)(),p=(0,r.Rb)(o.getConfig(),c.pie),h=(0,l.P)(t),g=h.append("g");g.attr("transform","translate(225,225)");let{themeVariables:u}=c,[f]=(0,r.VG)(u.pieOuterStrokeWidth);f??=2;let m=p.legendPosition,x=p.textPosition,$=p.donutHole>0&&p.donutHole<=.9?p.donutHole:0,w=(0,d.Nb1)().innerRadius(185*$).outerRadius(185),S=(0,d.Nb1)().innerRadius(185*x).outerRadius(185*x),v=g.append("g");v.append("circle").attr("cx",0).attr("cy",0).attr("r",185+f/2).attr("class","pieOuterCircle");let y=o.getSections(),b=D(y),T=[u.pie1,u.pie2,u.pie3,u.pie4,u.pie5,u.pie6,u.pie7,u.pie8,u.pie9,u.pie10,u.pie11,u.pie12],C=0;y.forEach(e=>{C+=e});let k=b.filter(e=>"0"!==(e.data.value/C*100).toFixed(0)),A=(0,d.PKp)(T).domain([...y.keys()]);v.selectAll("mySlices").data(k).enter().append("path").attr("d",w).attr("fill",e=>A(e.data.label)).attr("class",e=>{let t="pieCircle";return"hover"===p.highlightSlice?t+=" highlightedOnHover":p.highlightSlice===e.data.label&&(t+=" highlighted"),t}),v.selectAll("mySlices").data(k).enter().append("text").text(e=>(e.data.value/C*100).toFixed(0)+"%").attr("transform",e=>"translate("+S.centroid(e)+")").style("text-anchor","middle").attr("class","slice");let O=g.append("text").text(o.getDiagramTitle()).attr("x",0).attr("y",-200).attr("class","pieTitleText"),M=[...y.entries()].map(([e,t])=>({label:e,value:t})),R=g.selectAll(".legend").data(M).enter().append("g").attr("class","legend");R.append("rect").attr("width",18).attr("height",18).style("fill",e=>A(e.label)).style("stroke",e=>A(e.label)),R.append("text").attr("x",22).attr("y",14).text(e=>o.getShowData()?`${e.label} [${e.value}]`:e.label);let z=Math.max(...R.selectAll("text").nodes().map(e=>e?.getBoundingClientRect().width??0)),H=450,F=490,P=22*M.length;switch(m){case"center":R.attr("transform",(e,t)=>"translate("+(-z/2-22)+","+(22*t-22*M.length/2)+")");break;case"top":H+=P,R.attr("transform",(e,t)=>`translate(${-z/2-22}, ${22*t-185})`),v.attr("transform",()=>`translate(0, ${P+22})`);break;case"bottom":H+=P,R.attr("transform",(e,t)=>"translate("+(-z/2-22)+","+(22*t- -207)+")");break;case"left":F+=22+z,R.attr("transform",(e,t)=>"translate(-207,"+(22*t-22*M.length/2)+")"),v.attr("transform",()=>`translate(${z+18+4}, 0)`);break;default:F+=22+z,R.attr("transform",(e,t)=>"translate(216,"+(22*t-22*M.length/2)+")")}let N=O.node()?.getBoundingClientRect().width??0,W=Math.min(0,225-N/2),B=Math.max(F,225+N/2)-W;h.attr("viewBox",`${W} 0 ${B} ${H}`),(0,s.v2)(h,H,B,p.useMaxWidth)},"draw")},styles:C}}};