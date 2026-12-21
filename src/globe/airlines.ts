/**
 * Airlines from callsigns: a flight's callsign begins with its operator's
 * three-letter ICAO code and goes on with a number. The common codes have
 * their names here; others are shown as the code.
 */

/** The operator's code in a callsign, '' when it has none (a registration, a military callsign). */
export const airlineOf = (callsign: string): string => /^([A-Z]{3})\d/.exec(callsign)?.[1] ?? '';

const NAMES =
  'AAL American Airlines|AAR Asiana Airlines|ACA Air Canada|AEE Aegean Airlines|AFR Air France|AIC Air India|AMX Aeroméxico|ANA All Nippon Airways|ANZ Air New Zealand|ARG Aerolíneas Argentinas|ASA Alaska Airlines|ASH Mesa Airlines|AUA Austrian Airlines|AVA Avianca|AZU Azul|BAW British Airways|BEL Brussels Airlines|BOX AeroLogic|BTI airBaltic|CAL China Airlines|CCA Air China|CES China Eastern Airlines|CFG Condor|CHH Hainan Airlines|CKS Kalitta Air|CLX Cargolux|CPA Cathay Pacific|CSN China Southern Airlines|CTN Croatia Airlines|CXA XiamenAir|DAL Delta Air Lines|DLH Lufthansa|EDV Endeavor Air|EIN Aer Lingus|EJA NetJets|EJU easyJet Europe|ELY El Al|ENY Envoy Air|ETD Etihad Airways|ETH Ethiopian Airlines|EVA EVA Air|EWG Eurowings|EXS Jet2|EZS easyJet Switzerland|EZY easyJet|FDB flydubai|FDX FedEx|FFT Frontier Airlines|FIN Finnair|GEC Lufthansa Cargo|GIA Garuda Indonesia|GJS GoJet Airlines|GLO Gol|GTI Atlas Air|HAL Hawaiian Airlines|IBE Iberia|IBK Norwegian|ICE Icelandair|IGO IndiGo|ITY ITA Airways|JAL Japan Airlines|JBU JetBlue|JIA PSA Airlines|JST Jetstar|KAL Korean Air|KLM KLM|KZR Air Astana|LAN LATAM|LOT LOT Polish Airlines|MAS Malaysia Airlines|MSR EgyptAir|NAX Norwegian|NJE NetJets Europe|NKS Spirit Airlines|NSZ Norwegian|PAC Polar Air Cargo|PGT Pegasus|PIA Pakistan International Airlines|QFA Qantas|QTR Qatar Airways|RAM Royal Air Maroc|ROT TAROM|RPA Republic Airways|RYR Ryanair|SAS SAS|SIA Singapore Airlines|SKW SkyWest Airlines|SVA Saudia|SWA Southwest Airlines|SWR Swiss|TAM LATAM Brasil|TAP TAP Air Portugal|THA Thai Airways|THY Turkish Airlines|TOM TUI Airways|TRA Transavia|TUI TUI fly|TVF Transavia France|UAE Emirates|UAL United Airlines|UPS UPS|VIR Virgin Atlantic|VJC VietJet Air|VLG Vueling|VOI Volaris|VOZ Virgin Australia|WIF Widerøe|WJA WestJet|WUK Wizz Air UK|WZZ Wizz Air';
let names: Map<string, string> | null = null;

export function airlineName(code: string): string {
  names ??= new Map(NAMES.split('|').map((x) => [x.slice(0, 3), x.slice(4)]));
  return names.get(code) ?? code;
}
