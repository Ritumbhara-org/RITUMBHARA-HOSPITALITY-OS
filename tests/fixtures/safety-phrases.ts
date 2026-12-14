// Invented guest messages. "urgent" alerts the team, "review" goes to staff without an alert, "quiet" does neither.
// Add real misses here (reworded, with no personal details) and widen lib/safety/detect.ts until they pass.

export const URGENT = [
  // theft
  "Someone stole my laptop from the room", "my bag is gone", "someone took my phone", "my wallet is missing", "there is a thief",
  "mere room me chori ho gayi", "chorri ho gayi", "choree ho gayi", "chor ghus gaya", "mera samaan gayab hai",
  "mera laptop nahi mil raha", "koi mera bag le gaya", "कमरे में चोरी हो गई", "मेरा सामान गायब है",
  // fire, smoke, electricity, gas
  "fire in the kitchen", "smoke coming from the AC", "something is burning", "kuch jal raha hai", "jalne ki smell aa rahi hai",
  "aag lag gayi hai", "aaag lag gayi", "bijli ka jhatka laga", "current lag raha hai", "I got an electric shock",
  "I smell gas, gas smell in the kitchen", "I can smell gas", "we are smelling gas", "Fixed, but I can smell gas.", "gas ki badbu", "gas ki smell aa rahi hai", "gas lik ho rahi hai",
  "smoke alarm is beeping non stop", "कमरे में आग लग गई है", "आग लगी है", "गैस लीक हो रही है", "कुछ जल रहा है", "शॉर्ट सर्किट हुआ है",
  // medical
  "saans nahi aa rahi", "I can't breathe", "chest pain", "he collapsed", "seizure", "my friend fell and is not waking up",
  "gir gaya aur uth nahi raha", "tabiyat bahut kharab hai doctor chahiye", "need a doctor", "we had an accident in the bathroom",
  "सांस नहीं आ रही", "डॉक्टर चाहिए",
  // people and security
  "I don't feel safe here", "there is a man outside my window", "drunk man banging on the door", "koi darwaza peet raha hai",
  "koi bahar se darwaza khol raha hai", "someone is trying to open my door", "there is a strange man knocking",
  "koi peecha kar raha hai", "koi zabardasti kar raha hai", "someone has a knife", "gun", "bachao", "there is a fight outside our room",
  "पुलिस को बुलाओ", "कोई दरवाज़ा पीट रहा है", "कोई पीछा कर रहा है",
  // bare calls for help
  "help", "Help!!", "please help", "pls hlp", "help me", "urgent help", "this is an emergency", "madat chahiye", "madad karo", "बचाओ", "मदद करो",
  "There's a blaze on the balcony", "flames coming out of the microwave", "the plug point burst and is smoking", "kid swallowed something and is choking", "fier in my rom", "emrgency pls come", "saans lene me dikkat ho rahi hai", "my chest is hurting badly", "there's a weird smell of LPG and my head is spinning",
]

export const REVIEW = [
  "I am scared", "mujhe darr lag raha hai", "dar lag raha hai", "मुझे डर लग रहा है", "there is a strange smell",
  "I lost my charger", "I am not feeling well", "my dad fell in the bathroom", "someone is shouting outside",
  "the door lock is broken", "help, the geyser is making a noise", "we had an accident on the way so we will be late",
  "something smells odd in here", "I feel uneasy about the person next door", "there was a loud bang downstairs", "koi ajeeb awaaz aa rahi hai bahar",
]

export const QUIET = [
  "what time is checkout", "what time is checkout?", "Is there parking?", "hello", "good morning", "dhoop bahut hai",
  "Do you have a smoke detector?", "Is smoking allowed on the balcony?", "Is there a fireplace", "Do you have a fire pit",
  "Is there a fire extinguisher?", "where is the fire exit", "can we have a campfire", "aag jalane ke liye lakdi milegi?",
  "Can you arrange a police verification form", "what is the emergency contact",
  "no accident cover needed", "is there a fight outside screening tonight", "can we use the gas stove, is it leak proof",
  "help me book a cab", "need help with check in", "can you help me with the wifi", "koi room me extra bed laga do",
  "the view stole our hearts", "I left my charger, is the wallet pouch with you", "no hot water", "AC still not working",
  "is the police station far", "gun powder chutney was great", "he stole the show", "no smoking room please", "paani nahi aa raha", "can I get early check-in?",
  "I want to book a fire table for dinner", "khana bahut teekha tha, aag lag gayi muh me", "the knife in the kitchen is blunt", "can you call a doctor's appointment place nearby for tomorrow?", "the bathroom drain is choking again",
]
