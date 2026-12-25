# 23. The 3D printer

Family Hub's **Printer** page shows the household's Bambu Lab printer: its camera, and what it says
about the print on its bed (how far through, which layer, when it should finish, temperatures, the
filament loaded). It is the same information Bambu Studio shows on its Device tab, on a page everyone
in the household can open at home or away.

Family Hub **only watches**. It cannot start, pause or stop a print, and nothing goes through Bambu's
cloud: the server talks to the printer directly over the home network.

Who sees the page: admins and full members. Guests and restricted profiles do not.

## What you need

- A Bambu Lab printer on the same home network as the server. This was set up with a P2S; the P1,
  X1, A1 and H2 printers talk the same way, though each says slightly different things.
- Three things from the printer:

| | Where to find it |
|---|---|
| **Its address** on the home network, such as `192.168.0.58` | The printer's screen: Settings, Network (or WLAN) |
| **Its serial number** | The printer's screen: Settings, Device. Also on the sticker at the back |
| **Its access code** | The printer's screen: Settings, Network (or WLAN), Access code |

## 1. Give the printer a fixed address

A printer's address can change when your router restarts, and the page would then lose it. In your
router's settings, find the printer in the list of devices and choose "always use this address" (often
called a DHCP reservation or a static lease).

## 2. Switch on the camera for the home network

On the printer's screen: Settings, then the video or camera settings, and switch on **LAN Only
Liveview** (some printers call it "LAN Mode Liveview"). Without it the status still works, but the
camera stays dark.

You do **not** need to switch on LAN Only Mode or Developer Mode. The printer keeps working with
Bambu Studio, Bambu Handy and the cloud exactly as before.

## 3. Tell Family Hub where the printer is

In Family Hub: **Admin, Hub, Connections, 3D printer**. Fill in the address, the serial number and the
access code, then press **Test**. It should say "Connected. The printer is talking to Family Hub."
Then **Save**.

The access code is kept in the server's `.env` file with the other passwords and is never shown
again. If the printer makes a new access code (it does when you refresh it on its screen), enter the
new one here.

## 4. Start the camera's converter

The printer's camera sends a kind of video browsers cannot play. A small program on the server
(go2rtc) converts it. On the server, in the Family Hub folder:

```
docker compose --profile printer up -d
```

Add `--profile printer` to the start command you already use, alongside your other profiles, so it
comes back after an update.

The converter has no sign-in of its own, so it is not reachable from outside Docker at all. The video
only ever reaches a browser through Family Hub, behind the usual sign-in.

## 5. Open the Printer page

**Printer** is in the side menu (under **More** on a phone).

- **The picture** is live video. Where a browser will not play it (some iPhones and iPads), the page
  shows a new still picture every few seconds instead. **Full screen** fills the screen with it.
- **The layer rule** beside the picture is a ruler marked in layers, filled as far as the print has
  got. It turns amber when the print is paused and red when it has stopped.
- **Progress and finish time** come from the printer's own estimate, so they shift a little as it
  prints.
- **Filament** shows each slot of the filament box, drawn fuller or emptier by what the printer
  thinks is left. Spools without a Bambu tag cannot be weighed, so they show no amount.

While nobody has the page open, no video is pulled from the printer.

## If something is wrong

| What you see | What to do |
|---|---|
| "Can't be reached" | The printer is off, or its address changed. Check the address on its screen against Admin, Hub, Connections (step 1 stops this happening) |
| Test says the access code was refused | Read the code off the printer's screen again; it changes when refreshed |
| Test says the printer let Family Hub in but said nothing | The serial number is wrong |
| Status works, "The camera is not sending a picture" | Check LAN Only Liveview is on (step 2) and the converter is running (step 4): `docker ps` should list `go2rtc` |
| A problem code such as 0700-2000-0002-0001 | The printer's own screen explains it and says what to do. Bambu's site explains every code too |
