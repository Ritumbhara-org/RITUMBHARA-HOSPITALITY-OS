import { prompt } from "@/lib/brain/answer"
import { askModel } from "@/lib/brain/model"
import { checkDraft } from "@/lib/brain/check"
export const dynamic = "force-dynamic"
export const maxDuration = 120
const F = [["f1","Parking","Free common parking inside the society, first come first served."],["f2","Cleaning and towels","Housekeeping is free, every day between 1 PM and 6 PM."],["f3","Cleaning and towels","Room heaters are not provided. Extra blankets can be given if the guest asks in advance."],["f4","Smoking and alcohol","Guests may drink alcohol inside the room. Smoking is not allowed indoors."],["f5","Couples and local IDs","Unmarried couples are allowed, with a valid ID for each guest."],["f6","Food and delivery","Delivery riders cannot enter the building. Orders have to be collected from the guard room."],["f7","Pets","Pets are allowed."],["f8","Washing machine and laundry","An iron is not provided."],["f9","Kitchen and cooking","The kitchenette has an induction cooktop, fridge and cookware."]].map(([id, topic, text]) => ({ id, topic, text }))
const SCHEMA = { type: "object", additionalProperties: false, required: ["known", "factIds", "reply"], properties: { known: { type: "boolean" }, factIds: { type: "array", items: { type: "string" } }, reply: { type: "string" } } }
const Q = ["Is parking available?", "are u ok with unmarried couple", "do we have a heater?", "Is it strictly no alcohol policy or are you guys flexible? What about wine?", "car parking ho jaegi kya", "Can I bring my dog?", "Hi, can we order food from zomato?", "Can we cook there and do you have an iron?", "room me smoking kar sakte hai kya", "Is there a swimming pool?", "Are you a real person?", "safai kab hoti hai", "pets allowed hai kya", "zomato se khana mangwa sakte hai?", "heater milega kya", "What time is housekeeping and can I get extra blankets?"]
export default async function P() {
  const out: string[] = []
  for (const q of Q) try { const d = await askModel({ system: prompt("Studio 1", "GUEST", F, " Do not share phone numbers, emails or links."), user: `<message>\n${q}\n</message>`, name: "unit_answer", schema: SCHEMA }) as never as { known: boolean; factIds: string[]; reply: string }; out.push(`${q} => [${checkDraft(d, F, "").ok ? "ok" : "held"}] ${d.reply}`) } catch (e) { out.push(`${q} => ERR ${(e as Error).message.slice(0, 120)}`) }
  return <pre>{out.join("\n")}</pre>
}
