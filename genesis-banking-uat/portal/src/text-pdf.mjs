// A plain text printout as a PDF (Courier 9 pt on A4 pages): the FinTerminal's printout of a peer message in FIN format (the bank
// owner: "i need a printout of the message in pdf in fin format").
const WIDTH=95,LINES=64;
// The base-14 Courier font is Latin-1: common typographic marks are written as their nearest ASCII (a middle dot, dashes, curly
// quotes, an ellipsis) so a FIN advice reads cleanly; anything else outside the printable range becomes "?".
const ASCII={'·':'-','–':'-','—':'-','‘':"'",'’':"'",'“':'"','”':'"','•':'*','…':'...',' ':' ','€':'EUR'};
const plain=line=>String(line).replace(/\t/g,'    ').replace(/[^\x20-\x7e]/g,char=>ASCII[char]??'?');
const escaped=line=>plain(line).replace(/[\\()]/g,char=>'\\'+char);
const wrapped=line=>{const text=plain(line);if(!text.length)return [''];const parts=[];for(let at=0;at<text.length;at+=WIDTH)parts.push(text.slice(at,at+WIDTH));return parts;};
export function textPdf(lines,{title=''}={}){
 const all=lines.flatMap(wrapped),pages=[];
 for(let at=0;at<Math.max(all.length,1);at+=LINES)pages.push(all.slice(at,at+LINES));
 const objects=[],add=text=>objects.push(text);
 const font=add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>'),tree=add(null),kids=[];
 for(const page of pages){
  const body=['BT','/F1 9 Tf','12 TL','40 800 Td',...page.map(line=>'('+escaped(line)+') Tj T*'),'ET'].join('\n');
  const content=add('<< /Length '+Buffer.byteLength(body,'latin1')+' >>\nstream\n'+body+'\nendstream');
  kids.push(add('<< /Type /Page /Parent '+tree+' 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 '+font+' 0 R >> >> /Contents '+content+' 0 R >>'));
 }
 objects[tree-1]='<< /Type /Pages /Kids ['+kids.map(id=>id+' 0 R').join(' ')+'] /Count '+kids.length+' >>';
 const catalog=add('<< /Type /Catalog /Pages '+tree+' 0 R >>'),info=add('<< /Title ('+escaped(title)+') /Producer (AVISPay FinTerminal) >>');
 let out='%PDF-1.4\n';const offsets=[];
 objects.forEach((object,index)=>{offsets.push(Buffer.byteLength(out,'latin1'));out+=(index+1)+' 0 obj\n'+object+'\nendobj\n';});
 const xref=Buffer.byteLength(out,'latin1');
 out+='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+offsets.map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('');
 out+='trailer\n<< /Size '+(objects.length+1)+' /Root '+catalog+' 0 R /Info '+info+' 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
 return Buffer.from(out,'latin1');
}
