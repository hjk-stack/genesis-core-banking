// A plain text printout as a PDF (Courier 9 pt on A4 pages): the FinTerminal's printouts in FIN format (the bank owner: "i need a
// printout of the message in pdf in fin format", "a professional printing", "all time for all details a pdf proof printer"). An
// optional AVISPay logo sits on the first page; a dark theme prints the interbank protocol as a black terminal proof, with the white
// logo straight on the black, and the light theme prints on white paper with the black logo.
const WIDTH=95,LINES=64,LOGO_H=34,BOTTOM=40,LEAD=12;
// The base-14 Courier font is Latin-1: common typographic marks are written as their nearest ASCII (a middle dot, dashes, curly
// quotes, an ellipsis) so a FIN advice reads cleanly; anything else outside the printable range becomes "?".
const ASCII={'·':'-','–':'-','—':'-','‘':"'",'’':"'",'“':'"','”':'"','•':'*','…':'...',' ':' ','€':'EUR'};
const plain=line=>String(line).replace(/\t/g,'    ').replace(/[^\x20-\x7e]/g,char=>ASCII[char]??'?');
const escaped=line=>plain(line).replace(/[\\()]/g,char=>'\\'+char);
// A long line wraps at the last space inside the width, so a word is never cut in the middle (the bank owner: "not cutting words
// in-middle"); a single token longer than the width (a raw FIN frame, a full UETR) still breaks, there being nowhere else. No space
// is added or stretched - a break only trims the whitespace it broke on (the bank owner: "not making unnecessary space between
// words in a text line").
const wrapped=line=>{
 let rest=plain(line);if(!rest.length)return [''];
 const parts=[];
 while(rest.length>WIDTH){
  let at=rest.lastIndexOf(' ',WIDTH);if(at<=0)at=WIDTH;
  parts.push(rest.slice(0,at).replace(/\s+$/,''));
  rest=rest.slice(at).replace(/^\s+/,'');
 }
 parts.push(rest);
 return parts;
};

// lines: the text; title: the PDF title; logo: {data:Buffer,w,h} drawn on the first page; dark: a black terminal background with
// light text; bandTitle: an optional heading beside the logo.
export function textPdf(lines,{title='',logo=null,dark=false,bandTitle=null}={}){
 const band=logo?LOGO_H+24:0;
 const logoW=logo?Math.round(LOGO_H*logo.w/logo.h):0;
 const all=lines.flatMap(wrapped),pages=[];
 const firstTop=band?842-band-12:800,firstCap=Math.max(1,Math.floor((firstTop-BOTTOM)/LEAD));
 for(let at=0;at<Math.max(all.length,1);){const cap=pages.length===0&&band?firstCap:LINES;pages.push(all.slice(at,at+cap));at+=cap;}
 const objects=[],add=text=>objects.push(text);
 const courier=add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>');
 const helv=bandTitle?add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>'):null;
 const image=logo?add('<< /Type /XObject /Subtype /Image /Width '+logo.w+' /Height '+logo.h+' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+logo.data.length+' >>\nstream\n'+logo.data.toString('latin1')+'\nendstream'):null;
 const tree=add(null),kids=[];
 const ink=dark?'0.80 0.92 0.80 rg ':'0 0 0 rg ';
 pages.forEach((page,index)=>{
  const first=index===0&&band;
  const startY=first?firstTop:800;
  const parts=[];
  if(dark)parts.push('0 0 0 rg 0 0 595 842 re f');
  if(first){
   parts.push('q '+logoW+' 0 0 '+LOGO_H+' 40 '+(842-18-LOGO_H)+' cm /Im0 Do Q');
   if(bandTitle)parts.push('BT /F2 13 Tf '+(dark?'1 1 1 rg ':'0 0 0 rg ')+(40+logoW+16)+' '+(842-18-LOGO_H/2-4)+' Td ('+escaped(bandTitle)+') Tj ET');
   // No rule under the logo (the bank owner: "remove the first horizontal line as it is covering trough text") - the logo alone heads the page.
  }
  parts.push(['BT','/F1 9 Tf',LEAD+' TL',ink,'40 '+startY+' Td',...page.map(line=>'('+escaped(line)+') Tj T*'),'ET'].join('\n'));
  const body=parts.join('\n');
  const content=add('<< /Length '+Buffer.byteLength(body,'latin1')+' >>\nstream\n'+body+'\nendstream');
  const resources='/Font << /F1 '+courier+' 0 R'+(helv?' /F2 '+helv+' 0 R':'')+' >>'+(first&&image?' /XObject << /Im0 '+image+' 0 R >>':'');
  kids.push(add('<< /Type /Page /Parent '+tree+' 0 R /MediaBox [0 0 595 842] /Resources << '+resources+' >> /Contents '+content+' 0 R >>'));
 });
 objects[tree-1]='<< /Type /Pages /Kids ['+kids.map(id=>id+' 0 R').join(' ')+'] /Count '+kids.length+' >>';
 const catalog=add('<< /Type /Catalog /Pages '+tree+' 0 R >>'),info=add('<< /Title ('+escaped(title)+') /Producer (AVISPay FinTerminal) >>');
 let out='%PDF-1.4\n';const offsets=[];
 objects.forEach((object,index)=>{offsets.push(Buffer.byteLength(out,'latin1'));out+=(index+1)+' 0 obj\n'+object+'\nendobj\n';});
 const xref=Buffer.byteLength(out,'latin1');
 out+='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+offsets.map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('');
 out+='trailer\n<< /Size '+(objects.length+1)+' /Root '+catalog+' 0 R /Info '+info+' 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
 return Buffer.from(out,'latin1');
}
