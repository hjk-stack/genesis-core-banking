// The bank owner: "we have as well a mismatch between US and European dots and commas in figures and for monies writing" and
// "Only European form must be accepted in all the banking": a figure is written 1.234.567,89, dots group the thousands and a
// comma starts the decimals.
export const EUROPEAN_PATTERN='(?:\\d{1,3}(?:\\.\\d{3})+|\\d+)(?:,\\d+)?';
const typedForm=new RegExp('^'+EUROPEAN_PATTERN+'$');
// A plain number as the bank keeps it ("1234567.89") written the European way ("1.234.567,89").
export function european(value){
 const match=/^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value??'').trim());
 return match?match[1]+match[2].replace(/\B(?=(\d{3})+(?!\d))/g,'.')+(match[3]?','+match[3]:''):String(value??'');
}
// A typed figure in the European form only ("50.000.000", "50000000", "1.000,50") as the plain number the bank keeps; a US
// form ("1,000.50") or a point as the decimal sign ("1000.50") is no figure here.
export function plainNumber(text){
 const typed=String(text??'').trim();
 return typedForm.test(typed)?typed.replace(/\./g,'').replace(',','.'):null;
}
// The attributes of a field that takes a figure: the European form only, a decimal keypad on phones and tablets.
export const FIGURE_FIELD=`inputmode="decimal" pattern="${EUROPEAN_PATTERN}" data-figure`;
// A field that takes money: the same, with at most two decimals (1.234,56).
export const MONEY_FIELD=`inputmode="decimal" pattern="(?:\\d{1,3}(?:\\.\\d{3})+|\\d+)(?:,\\d{1,2})?" data-figure`;
// A figure field's plain number; a field not written the European way turns red and gives null, so nothing is sent.
export function figureValue(field){
 const plain=plainNumber(field.value);
 if(plain===null)field.setAttribute('aria-invalid','true');else field.removeAttribute('aria-invalid');
 return plain;
}
