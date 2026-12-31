// What guests ask about, in English, Hindi and Hinglish. PURE. Used to sort facts and questions, to show what a brain
// does not know yet, and to spot patterns for management. Order matters: the first match wins.

interface Topic { name: string; /** Asked often enough that every unit should have a fact. */ core: boolean; words: RegExp }

const TOPICS: Topic[] = [
  { name: "Early check-in", core: true, words: /early|check.?in.{0,25}(before|pehle|\b(8|9|10|11|12) ?(am|baje))|jaldi|(8|9|10|11|12) ?(am|baje).{0,20}check.?in/ },
  { name: "Late check-out", core: true, words: /late check|check.?out.{0,25}(late|extend|after|baad|\b(11|12|1|2|3|4) ?(am|pm|baje))|extend/ },
  { name: "Hot water", core: true, words: /geyser|gyser|gijar|hot water|garam pani|गीजर|गरम पानी/ },
  { name: "Wi-Fi", core: true, words: /wi.?fi|internet|network|वाई.?फाई|इंटरनेट/ },
  { name: "Power backup", core: true, words: /power|backup|generator|inverter|electricity|light (chali|gayi|nahi)|bijli|बिजली/ },
  { name: "Air conditioning", core: true, words: /\bac\b|\ba\.c\b|air.?con|cooler|heater|एसी|हीटर/ },
  { name: "Parking", core: true, words: /park|gaadi|gadi|\bcar\b|bike|two.?wheeler|पार्किंग|गाड़ी/ },
  { name: "Couples and local IDs", core: true, words: /couple|unmarried|girlfriend|boyfriend|local id|gf\b|bf\b|शादी|कपल/ },
  { name: "ID proof", core: true, words: /aadhaa?r|\bids?\b|id proof|licen[cs]e|passport|document|आधार/ },
  { name: "Visitors and extra guests", core: true, words: /visitor|friends? (come|aa|visit)|extra (guest|person|bed|mattress)|how many (people|guest)|kitne log|मेहमान/ },
  { name: "Pool", core: false, words: /pool|swim|पूल/ },
  { name: "Kitchen and cooking", core: true, words: /kitchen|cook|utensil|induction|\bgas\b|fridge|microwave|kettle|stove|रसोई|खाना बना/ },
  { name: "Food and delivery", core: true, words: /breakfast|lunch|dinner|\bfood\b|meal|swiggy|zomato|deliver|restaurant|khana|नाश्ता|खाना/ },
  { name: "Washing machine and laundry", core: true, words: /washing|laundry|\biron|kapde|dryer/ },
  { name: "Cleaning and towels", core: true, words: /clean|towel|linen|bed.?sheet|dirty|housekeep|blanket|toiletr|soap|shampoo|safai|सफाई|तौलिया/ },
  { name: "Smoking and alcohol", core: true, words: /smok|cigar|alcohol|drink|hookah|sharab|beer|शराब/ },
  { name: "Parties and noise", core: true, words: /party|music|noise|loud|celebrat|decorat|birthday|पार्टी/ },
  { name: "Pets", core: true, words: /\bpets?\b|\bdogs?\b|\bcats?\b|कुत्त/ },
  { name: "Price and payment", core: false, words: /price|discount|rate|cost|charge|refund|pay|deposit|kitna|kitne ka|invoice|gst|कीमत|पैसे/ },
  { name: "Cancellation", core: false, words: /cancel|reschedul|change.{0,10}date/ },
  { name: "Keys and entry", core: true, words: /\bkeys?\b|\block|door|gate|\bcode\b|entry|access card|guard|chabi|चाबी|दरवाज/ },
  { name: "Location and directions", core: true, words: /location|address|direction|reach|\bmap|where is|how far|distance|station|airport|kahan|kaha |रास्ता|पता|कहाँ/ },
  { name: "Nearby places", core: true, words: /near|visit|tourist|place to|sightsee|market|ghoom|temple|fort|घूम/ },
  { name: "Gym and shared areas", core: false, words: /gym|rooftop|terrace|library|play.?room|\blift\b|elevator|balcony/ },
  { name: "TV", core: false, words: /\btv\b|television|netflix|hotstar|टीवी/ },
  { name: "Check-in and check-out times", core: true, words: /check.?in|check.?out|time|चेक/ },
]

export const OTHER = "Other"
export const TOPIC_NAMES = [...TOPICS.map((t) => t.name), OTHER]
export const CORE_TOPICS = TOPICS.filter((t) => t.core).map((t) => t.name)

export function topicOf(text: string): string {
  const t = text.toLowerCase()
  return TOPICS.find((x) => x.words.test(t))?.name ?? OTHER
}
