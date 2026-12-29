// 🎟️ The emails people get about an event they signed up for (confirmed, waitlist, reminder, updated, paid, cancelled): a ticket in the look of the site.
// Everything passed in is ready-made HTML (already escaped). Email apps only understand old-style tables and inline styles, so that's what this uses.
const F = "font-family:Outfit,'Avenir Next',Avenir,'Helvetica Neue',Helvetica,Arial,sans-serif";
const INK = "#76220b", TEXT = "#373d3b", SOFT = "#776867", ROSE = "#ce8491", BLUSH = "#f2d8d7", CREAM = "#fef7f4", BAND = "#daa3ac";
const WRAP = "word-break:break-word;overflow-wrap:anywhere";
const KICK = `${F};font-size:11px;line-height:1.4;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:${SOFT}`;

export const rmBtn = (href, label, light) => `<a href="${href}" style="display:inline-block;margin:5px 4px;padding:13px 24px;border-radius:999px;border:2px solid ${INK};background:${light ? "#ffffff" : INK};color:${light ? INK : "#ffffff"};${F};font-size:15px;line-height:1.2;font-weight:700;text-decoration:none">${label}</a>`;
export const rmLink = (href, label) => `<a href="${href}" style="color:${INK};font-weight:700;text-decoration:underline">${label}</a>`;
// A soft box with a small heading: payment, what changed, a note from the organizer…
export const rmBox = (label, html) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 14px"><tr><td style="background:${CREAM};border:2px solid ${BLUSH};border-radius:20px;padding:14px 18px;${F};font-size:15px;line-height:1.55;color:${TEXT};${WRAP}">${label ? `<div style="${KICK};color:${INK};margin:0 0 4px">${label}</div>` : ""}${html}</td></tr></table>`;
// Questions and answers, one under the other. rows = [[question, answer]]
export const rmList = (label, rows) => rows.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 14px;table-layout:fixed"><tr><td style="${KICK};color:${INK};padding:6px 2px 8px">${label}</td></tr>${rows.map(([q, a]) => `<tr><td style="padding:10px 2px;border-top:1px solid ${BLUSH};${F};${WRAP}"><div style="font-size:13px;line-height:1.4;color:${SOFT}">${String(q).replace(/\n/g, "<br>")}</div><div style="margin-top:2px;font-size:15px;line-height:1.5;color:${TEXT};font-weight:600">${String(a).replace(/\n/g, "<br>")}</div></td></tr>`).join("")}</table>` : "";

// The ticket. img = the event's poster ("" = a calendar page with the day), day = { m, d, w }, rows = [[label, value]], stub = the part under the tear line.
export const rmTicket = ({ title, link, img, day, rows = [], pill = "", stub = [], off }) => {
  const poster = img ? `<a href="${link}" style="text-decoration:none"><img src="${img}" width="150" alt="" style="display:block;width:100%;max-width:150px;height:auto;border:0;border-radius:16px"></a>`
    : day ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:112px;border:2px solid ${off ? "#978b89" : INK};border-radius:18px;border-collapse:separate;background:#ffffff"><tr><td align="center" style="background:${off ? "#978b89" : ROSE};border-radius:15px 15px 0 0;padding:6px 2px;${F};font-size:13px;line-height:1.2;font-weight:700;letter-spacing:1.6px;color:#ffffff;text-transform:uppercase">${day.m}</td></tr><tr><td align="center" style="padding:6px 2px 0;${F};font-size:40px;line-height:1.05;font-weight:800;color:${off ? SOFT : INK}">${day.d}</td></tr><tr><td align="center" style="padding:0 2px 9px;${F};font-size:12px;line-height:1.3;font-weight:600;color:${SOFT}">${day.w}</td></tr></table>` : "";
  const facts = rows.map(([k, v]) => `<div style="margin:10px 0 0"><div style="${KICK}">${k}</div><div style="${F};font-size:15px;line-height:1.4;font-weight:600;color:${TEXT};${WRAP}">${v}</div></div>`).join("");
  const edge = off ? "#978b89" : ROSE;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px;border:2px solid ${edge};border-radius:26px;border-collapse:separate;background:#ffffff;background-image:linear-gradient(160deg,#ffffff,${CREAM})"><tr><td style="padding:18px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed"><tr>${poster ? `<td width="${img ? "38%" : "31%"}" valign="top" style="padding-right:16px">${poster}</td>` : ""}<td valign="top"><div style="${F};font-size:21px;line-height:1.2;font-weight:800;color:${off ? SOFT : INK};${WRAP}${off ? ";text-decoration:line-through" : ""}">${title}</div>${facts}</td></tr></table></td></tr>
${pill || stub.length ? `<tr><td style="border-top:2px dashed ${edge};padding:14px 18px 16px">${pill ? `<div style="margin:0 0 ${stub.length ? 8 : 0}px"><span style="display:inline-block;padding:6px 16px;border-radius:999px;background:${off ? "#ece6e4" : BLUSH};color:${off ? SOFT : INK};${F};font-size:14px;line-height:1.3;font-weight:700">${pill}</span></div>` : ""}${stub.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed">${stub.map(([k, v]) => `<tr><td width="30%" valign="top" style="padding:5px 10px 5px 0;${KICK};line-height:1.9">${k}</td><td valign="top" style="padding:5px 0;${F};font-size:15px;line-height:1.45;font-weight:600;color:${TEXT};${WRAP}">${v}</td></tr>`).join("")}</table>` : ""}</td></tr>` : ""}</table>`;
};

// The whole email. icon = a picture in assets/mail (going, waitlist, reminder, updated, paid, cancelled).
export const regMail = (origin, { icon = "going", heading, preheader = "", intro = "", body = "", buttons = "", after = "", more = "", footer = "" }) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only"><title>4DASISTAS</title></head><body style="margin:0;padding:0;background:${CREAM};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${CREAM}" style="background-color:${CREAM}">
<tr><td align="center" bgcolor="${BAND}" style="background-color:${BAND};background-image:linear-gradient(to bottom,${BAND} 35%,#e6bfc4 62%,#f5dfdd 84%,${CREAM});padding:26px 16px 18px"><a href="${origin}" style="text-decoration:none;${F};font-size:26px;font-weight:800;letter-spacing:3px;color:#ffffff"><img src="${origin}/assets/logo-4ds.png" width="92" alt="4DASISTAS" style="display:block;width:92px;height:auto;border:0;margin:0 auto 14px"></a><img src="${origin}/assets/mail/${icon}.png" width="104" height="104" alt="" style="display:block;width:104px;height:104px;border:0;margin:0 auto"></td></tr>
<tr><td align="center" style="padding:0 14px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px"><tr><td style="${F};color:${TEXT};font-size:16px;line-height:1.55">
<h1 style="margin:0 0 8px;${F};font-size:29px;line-height:1.18;font-weight:800;letter-spacing:-.3px;color:${INK};text-align:center;${WRAP}">${heading}</h1>
<div style="margin:0 4px 20px;text-align:center;${WRAP}">${intro}</div>
${body}
${buttons ? `<div style="margin:6px 0 14px;text-align:center">${buttons}</div>` : ""}
${after ? `<div style="margin:0 6px 14px;text-align:center;font-size:13px;line-height:1.5;color:${SOFT}">${after}</div>` : ""}
${more}
</td></tr></table></td></tr>
<tr><td align="center" bgcolor="${BAND}" style="background-color:${BAND};background-image:linear-gradient(to top,${BAND} 30%,#e6bfc4 58%,#f5dfdd 82%,${CREAM});padding:44px 20px 26px;${F};font-size:13px;line-height:1.6;color:${INK}">${footer ? `<div style="max-width:440px;margin:0 auto 8px">${footer}</div>` : ""}<a href="${origin}" style="color:${INK};font-weight:800;text-decoration:none;letter-spacing:.4px">4dasistas.ca</a></td></tr>
</table></body></html>`;
