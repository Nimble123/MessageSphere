# MessageSphere UX Improvement Plan

Goal: portal ko power-user/operator bhasha se first-time reseller/client ke liye samajhne layak banana — bina koi flow tode (auth, pending approval, credits, campaign, billing, white-label sab pehle jaise chalenge).

## Phase 1 — Quick wins + guidance (implement ho raha hai)

Order: pehle shabd/labels (sabse kam risk), phir guidance (checklist, cost estimate, explainers), phir polish (a11y, formatting, script loading).

1. **Plain-language renaming** — sidebar/topbar labels simple English me: Team, Contacts, Link Clicks, Activity Log, India/International Credits, SMS (GSM ki jagah), Delivery Rate, Blocked Numbers, har jagah "Campaign". IDs/handlers same.
2. **Channel names plain + one-line helper** — Photo/Video Message, Button Message (Call/Link), Photo + Button Message, Text Message, Send from Own SIM. Values unchanged.
3. **Purana domain/placeholder hatao** — `messagesphere.nmedialabs.in` hardcode ki jagah current host/APP_DOMAIN; "Exhume Messaging" → generic placeholder; sidebar default email neutral; `admin123` references (dead code + AUDIT_README) hatao.
4. **Register screen** — demo checkbox pre-ticked nahi; demo ek saaf alag choice ("Try Free Demo") taaki asal reseller galti se demo na bana le. Backend contract same.
5. **Onboarding checklist** — reseller/client dashboard par "Get Started" card: brand set karo (reseller), contacts add karo, pehla campaign bhejo, credits top-up karo. Deep-links + tick jab ho jaye (existing data se), dismiss option, khali dashboard par bada "Send your first campaign" CTA.
6. **Cost estimate before sending** — WhatsApp + Bulk SMS composer me send button ke upar live line: recipients × credits = total, balance after; balance kam ho to laal warning.
7. **Official vs Unofficial API samjhaya** — plain comparison (price, template approval, ban risk) + recommended default.
8. **Top-up explainer + plan pricing** — Top-up page par 3-step banner (pay → UTR → approval ke baad credits, manual hai instant nahi); Credit Plans par per-message price saaf (₹/SMS, ₹/WhatsApp).
9. **Contacts import** — sample CSV download + number format note upload se pehle.
10. **Login page copy** — enterprise jargon hata kar chhote business ke fayde ki bhasha; daave wahi jo sach hain.
11. **Accessibility quick wins** — focus ring wapas, nav keyboard-focusable, mobile tap target ~40px, chhota body text bada.
12. **Number formatting** — har jagah en-IN (1,00,000 style).
13. **Activity Log humanised labels** — `login_success` jaise code ki jagah plain text.
14. **Script loading** — defer jahan safe; xlsx/chart.js lazy-load agar bina tode ho sake.

### Risks (Phase 1)
- Monolith frontend (index.html 10.8k + app.js 19k lines): label change galti se JS string-match tod sakta hai — isliye sirf dikhai dene wale text badle jayenge, ids/values/handlers nahi; har chunk ke baad syntax+lint+tests.
- Cost estimate: frontend ke paas jo rate/balance data hai wahi use hoga; jahan exact cost client-side nahi hai wahan number invent nahi hoga, fallback text aayega.
- Checklist state: jo step existing API/data se derive nahi hota wo unticked + link ke saath dikhega (galat tick se behtar).

## Phase 2 — Bade badlav (user review ke baad, abhi implement nahi)

| Item | Scope | Risk | Effort |
|---|---|---|---|
| Campaign 3-step wizard | Composer ko Message → Numbers → Review steps me todna, advanced options band | Medium-high: composer state/validation dobara likhna padega, campaign bhejna sabse critical flow hai | 3-5 din |
| Credits ek page (tabs) | Wallet + Top-up + Plans merge, ek shabd "Credits" | Medium: billing approval flow ke links/redirects | 2-3 din |
| People ek area (tabs) | Users/Resellers/Team merge: Clients / Resellers / Staff tabs | Medium: role-based visibility har tab par | 2-3 din |
| Asli Reports page | Sent/delivered/failed/clicks by campaign + export | Medium: naye aggregate queries, bade data par performance | 3-4 din |
| White-label form simple | 20+ fields → 4 pehle (naam, logo, rang picker, support phone), baaki Advanced | Low-medium: settings save/load mapping | 1-2 din |
| Mobile table → cards | Tables ko mobile par card list | Medium: har table alag markup | 2-4 din |
| app.js split + minify | Modules me todna, build step | High: bina test coverage ke regression risk; pehle smoke tests chahiye | 1-2 hafte |

## Verification
Har chunk ke baad: `npm run check-syntax`, `npm run lint`, `npm test`. Live verify: login/register (demo unticked), dashboard checklist (reseller/client), campaign composer cost line, top-up banner, contacts sample CSV, renamed labels har role me.
