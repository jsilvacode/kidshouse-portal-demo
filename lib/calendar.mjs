export const summerClosures=[
  {date:"2026-12-08",name:"Inmaculada Concepción"},
  {date:"2026-12-25",name:"Navidad"},
  {date:"2027-01-01",name:"Año Nuevo"}
];
export const chileDate=(now=Date.now())=>new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Santiago",year:"numeric",month:"2-digit",day:"2-digit"}).format(now);
