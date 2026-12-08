# Setting up the Bard on Discord

The Bard is optional. You only need this if you want voice notes from your Discord table.
You will create **your own** Discord application — Gloam Chronicle never ships a shared bot or token.

## 1. Create the application
1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and choose **New Application**.
   Give it any name you like.
2. On **General Information**, copy the **Application ID**. You will paste it into Gloam Chronicle.

## 2. Create the bot
1. Open the **Bot** page. Choose **Reset Token** and copy the token. **Treat it like a password.**
   Never paste it into chat, screenshots, issues or files in this repository.
2. Leave all **Privileged Gateway Intents** switched off (Presence, Server Members, Message Content).
   The Bard only needs `Guilds` and `GuildVoiceStates`.

## 3. Invite it to your server
1. Open **Installation** (or **OAuth2 → URL Generator**). Choose the scopes `bot` and `applications.commands`.
2. Choose the bot permissions **View Channels**, **Send Messages** and **Connect**.
3. Open the generated link and add the bot to the server you run games in.

## 4. Enter the details in Gloam Chronicle
1. In Discord, turn on **Settings → Advanced → Developer Mode**. Right-click your server → **Copy Server ID**,
   and right-click your own name → **Copy User ID**.
2. In Gloam Chronicle, open **Bard → Discord voice bot settings** and fill in the application ID, server ID, your user ID,
   a text channel for the recording notice, and the bot token. The token is encrypted with Windows
   (Electron `safeStorage`) and stored only in your Gloam Chronicle profile.
3. Start the bot from the same panel.

## 5. Running a session
- `/bard-start` — the GM starts capture. The Bard posts a visible notice in the text channel **before** it
  joins voice, and refuses if it cannot.
- `/bard-withdraw` — anyone can stop the recording.
- `/bard-leave` — the GM stops and disconnects the bot.
- `/bard-status` — shows whether capture is on.
- `/bard-request`, `/bard-consent`, `/bard-join` — an optional flow where each person clicks to consent first.

Someone joining or leaving the voice channel ends capture; the GM must start again.

## Be a good host
Tell everyone at the table before you record, and let anyone opt out. Recording laws differ by country and
state — some require everyone's consent. Follow Discord's
[Developer Policy](https://discord.com/developers/docs/policies-and-agreements/developer-policy) and Terms of Service.
