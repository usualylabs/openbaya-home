export interface Env {
  DB: D1Database;
  HUB_VERSION: string;
  /** One-time key that lets the first phone create the household. Unset after setup if you like. */
  SETUP_KEY?: string;
  /** base64url 32-byte key that encrypts calendar source config (URLs, tokens) at rest. */
  CONFIG_KEY?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  /** The Alexa skill's ID (amzn1.ask.skill...). When set, requests from other skills are refused. */
  ALEXA_SKILL_ID?: string;
  /** Alexa notifications (yellow light): the skill's client ID and secret, from the developer console. */
  ALEXA_CLIENT_ID?: string;
  ALEXA_CLIENT_SECRET?: string;
  /** Proactive Events endpoint; defaults to Europe, development stage. */
  ALEXA_EVENTS_URL?: string;
  /** Voice Monkey (spoken announcements): API token and speaker device ID(s), comma-separated. */
  VOICEMONKEY_TOKEN?: string;
  VOICEMONKEY_DEVICE?: string;
}
