// The price answer before booking. Invented messages.
import { test } from "node:test"
import assert from "node:assert/strict"
import { asksStayPrice, isPriceReply, priceReply } from "../lib/inbox/voice"

test("only the plain price-of-the-stay question is answered", () => {
  for (const q of ["Price?", "Hi\nprice please", "How much for one night?", "What is the rent for 2 nights?", "price for 24 dec to 26 dec for 2 guests", "kitna hai ek raat ka", "What will be the pricing"]) assert.ok(asksStayPrice(q, false), q)
  for (const q of ["Any discount?", "Best price can you give?", "How much for late checkout?", "Is there any extra charge for the kitchen?", "How much for the chef?", "Price and is it available?", "How much time will it take?", "Can you do 1500 per night?", "Is this the price for 2 days?", "Price? also the geyser is not working", "Hi"]) assert.ok(!asksStayPrice(q, false), q)
  assert.ok(!asksStayPrice("How much?", true), "after the host wrote, it is about what the host said")
  assert.ok(asksStayPrice("room rent", true))
})

test("the reply names the site, never an amount, and is recognised later", () => {
  for (const seed of ["a", "b", "c", "d", "e"]) for (const q of ["Price?", "kitna hai"]) {
    const r = priceReply("AIRBNB", q, seed)!
    assert.match(r, /Airbnb/); assert.doesNotMatch(r, /\d|₹|https?:|\{/)
    assert.ok(isPriceReply(r + "\n\n(x)"), r)
  }
  assert.match(priceReply("BOOKING_COM", "price", "a")!, /Booking\.com/)
  assert.equal(priceReply("WHATSAPP", "price", "a"), null)
  assert.ok(!isPriceReply("You can check in any time after 11:45 AM."))
})
