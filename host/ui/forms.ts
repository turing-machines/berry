export type InputRequest = Readonly<{question:string; details?:string; options:readonly Readonly<{id:string;label:string}>[]; multiple:boolean; allowText:boolean}>
export type InputAnswer = Readonly<{status:'answered'|'declined'; selected:readonly string[]; text:string}>
