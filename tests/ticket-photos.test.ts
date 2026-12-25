import { test } from "node:test"
import assert from "node:assert/strict"
import { isTwilioMedia, photoLinks } from "../lib/tickets/photos"
import { parseFixAnswer } from "../lib/tickets/fix-answer"

const PHOTO = "https://api.twilio.com/2010-04-01/Accounts/AC0/Messages/MM0/Media/ME0"

test("only Twilio's own media address is fetched", () => {
  assert.equal(isTwilioMedia(PHOTO), true)
  for (const bad of ["", "nope", PHOTO.replace("https", "http"), PHOTO.replace("api.twilio.com", "api.twilio.com.evil.test"), PHOTO.replace("https://", "https://x@"), PHOTO.replace(".com/", ".com:8443/"),
    "https://api.twilio.com/2010-04-01/Accounts/AC0/Messages.json", PHOTO + "/../../../Messages", "meta-media:12345"]) assert.equal(isTwilioMedia(bad), false, bad)
})

test("photo links are read from a list or from JSON text", () => {
  assert.deepEqual(photoLinks([PHOTO, 3, null]), [PHOTO])
  assert.deepEqual(photoLinks(JSON.stringify([PHOTO])), [PHOTO])
  for (const none of [undefined, null, "", "{", "{}", {}]) assert.deepEqual(photoLinks(none), [])
})

test("only a plain yes or no is an answer", () => {
  for (const yes of ["YES", " yes. ", "Yes, thanks!", "haan ji", "हाँ", "जी हां"]) assert.equal(parseFixAnswer(yes), "YES", yes)
  for (const no of ["No", "no!", "not fixed", "nahi", "नहीं"]) assert.equal(parseFixAnswer(no), "NO", no)
  for (const other of ["", "👍", "yes but the tap leaks", "no hot water", "yes there is smoke", "ok", "when?"]) assert.equal(parseFixAnswer(other), null, other)
})
