// The Wi-Fi lines of the booking and pre-arrival messages. These go out days early, so they never carry the network
// or password: the arrival-day message (lib/guests/arrival-wifi-job.ts) or a WIFI reply does.

import { arrivalWifiConfig } from "./arrival-wifi-job"

export function arrivalWifiPlaceholder(): { network: string; password: string } {
  return arrivalWifiConfig().enabled
    ? { network: "Sent on your arrival day", password: "Or reply WIFI from 24 hours before check-in" }
    : { network: "Not shared in advance", password: "Reply WIFI from 24 hours before check-in" }
}
