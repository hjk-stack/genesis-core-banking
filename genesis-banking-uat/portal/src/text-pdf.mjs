// A plain text printout as a PDF (Courier 9 pt on A4 pages): the FinTerminal's printouts in FIN format (the bank owner: "i need a
// printout of the message in pdf in fin format", "a professional printing", "all time for all details a pdf proof printer"). An
// optional AVIS Leaf logo sits in a band on the first page; a dark theme prints the interbank protocol as a black terminal proof.
const WIDTH=95,LINES=64,BAND_H=76,FIRST_WITH_BAND=59;
// The base-14 Courier font is Latin-1: common typographic marks are written as their nearest ASCII (a middle dot, dashes, curly
// quotes, an ellipsis) so a FIN advice reads cleanly; anything else outside the printable range becomes "?".
const ASCII={'·':'-','–':'-','—':'-','‘':"'",'’':"'",'“':'"','”':'"','•':'*','…':'...',' ':' ','€':'EUR'};
const plain=line=>String(line).replace(/\t/g,'    ').replace(/[^\x20-\x7e]/g,char=>ASCII[char]??'?');
const escaped=line=>plain(line).replace(/[\\()]/g,char=>'\\'+char);
const wrapped=line=>{const text=plain(line);if(!text.length)return [''];const parts=[];for(let at=0;at<text.length;at+=WIDTH)parts.push(text.slice(at,at+WIDTH));return parts;};

// lines: the text; title: the PDF title; logo: {data:Buffer,w,h} drawn in the first page's band; dark: a black terminal background
// with light text; bandTitle: the heading shown beside the logo in the band.
export function textPdf(lines,{title='',logo=null,dark=false,bandTitle=null}={}){
 const band=!!logo;
 const all=lines.flatMap(wrapped),pages=[];
 // The first page holds fewer lines where the band takes the top; the rest hold a full page.
 for(let at=0;at<Math.max(all.length,1);){const cap=pages.length===0&&band?FIRST_WITH_BAND:LINES;pages.push(all.slice(at,at+cap));at+=cap;}
 const objects=[],add=text=>objects.push(text);
 const courier=add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>');
 const helv=bandTitle?add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>'):null;
 const image=logo?add('<< /Type /XObject /Subtype /Image /Width '+logo.w+' /Height '+logo.h+' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+logo.data.length+' >>\nstream\n'+logo.data.toString('latin1')+'\nendstream'):null;
 const tree=add(null),kids=[];
 const bg=dark?'0 0 0 rg 0 0 595 842 re f\n':'';
 const ink=dark?'0.80 0.92 0.80 rg ':'0 0 0 rg ';
 pages.forEach((page,index)=>{
  const first=index===0&&band;
  const startY=first?842-BAND_H-16:800;
  const parts=[];
  if(dark)parts.push('0 0 0 rg 0 0 595 842 re f');
  if(first){
   if(dark)parts.push('1 1 1 rg 0 '+(842-BAND_H)+' 595 '+BAND_H+' re f');
   parts.push('q 46 0 0 46 40 '+(842-BAND_H+15)+' cm /Im0 Do Q');
   if(bandTitle)parts.push('BT /F2 14 Tf 0 0 0 rg 102 '+(842-40)+' Td ('+escaped(bandTitle)+') Tj ET');
   parts.push('0.55 0.55 0.55 RG 0.6 w 40 '+(842-BAND_H)+' m 555 '+(842-BAND_H)+' l S');
  }
  parts.push(['BT','/F1 9 Tf','12 TL',ink,'40 '+startY+' Td',...page.map(line=>'('+escaped(line)+') Tj T*'),'ET'].join('\n'));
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
