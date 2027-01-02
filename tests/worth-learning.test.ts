// What the evening learning suggests to the owner, and what it leaves out. Invented places.
import { test } from "node:test"
import assert from "node:assert/strict"
import { alreadyKnown, worthLearning } from "../lib/brain/worth-learning"

test("one guest's exception, a guest's ID, and an address are not facts about the unit", () => {
  for (const t of ["Guests may check in at around 12 pm.", "Guests may check in at around 12\u202fpm.", "Check‑in can be arranged by 11:30 am.", "Late check-out is possible.", "The guest’s ID has been verified.", "The booking has been confirmed.", "The pool is closed today.",
    "The address of Studio 9 is Hill Road, Sunpur.", "The unit is located at Block B7, 3rd Floor, Flat No. 901, Sunpur."]) assert.equal(worthLearning(t), false, t)
  for (const t of ["Smoking is allowed only on the balcony.", "Self check-in with a smart lock.", "The guard at the main gate hands over the keys.", "There is a lift to the 12th floor.", "Guests have to collect food orders from the gate.", "Parking is free.", "The nearest station is about 7 km away."]) assert.ok(worthLearning(t), t)
})

test("what is known is not asked again, but the opposite of it is", () => {
  const heater = "Room heaters are not provided. Extra blankets can be given if the guest asks in advance."
  assert.ok(alreadyKnown(heater, "The unit does not provide heaters."))
  assert.ok(alreadyKnown(heater, "Extra blankets are available."))
  assert.ok(!alreadyKnown(heater, "Heaters are provided."))
  assert.ok(alreadyKnown("Pets are allowed.", "Guests can have pets."))
  assert.ok(!alreadyKnown("Parking is free.", "Parking for buses is free."))
  assert.ok(!alreadyKnown("There is a lift.", "The gym is open to guests."))
})
