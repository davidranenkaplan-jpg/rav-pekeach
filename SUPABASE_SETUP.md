# Supabase reports backend

This project uses Supabase Free for shared reports. No email/password form is shown in the app: the client creates a Supabase anonymous session and the Edge Function verifies that session before changing reports.

## One-time setup

1. Create a Supabase project on the Free plan. Copy the Project URL, public anon/publishable key, and project reference from Project Settings. Never put the service-role key in the website.
2. In Supabase Dashboard, open Authentication → Sign In / Providers and enable Anonymous Sign-Ins. The app will not ask riders to register or log in.
3. Copy .env.example to .env in StackBlitz and fill VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY. Add the same two public values to the website host's environment settings before building.
4. From the repository root, link the project and deploy the database and function with these commands:

npx supabase login
npx supabase link --project-ref YOUR_PROJECT_REF
npx supabase db push
npx supabase functions deploy reports --no-verify-jwt

The Edge Function uses the platform's server-side SUPABASE_SERVICE_ROLE_KEY; keep it in Supabase's function environment and never put it in .env or frontend code. The function checks every anonymous access token with Supabase Auth. The SQL migration enables row-level security and gives direct table access to neither anonymous nor signed-in browser clients.

## What the backend does

- Saves reports for all devices and returns active reports to all riders. Reports expire after 30 minutes; expired rows are deleted on the next list request.
- Stores report coordinates, text, anonymous author ID, confirmations and unique false-report flags. A confirmation extends that report's 30-minute lifetime.
- A second flag from a different Supabase anonymous account removes the report and creates a warning for its author. If a later report by that author is removed after a previous warning, the backend blocks further report creation.
- Caps report creation at five per anonymous user per ten minutes.

Anonymous sessions avoid a visible registration flow, but they are still pseudonymous accounts. Riders can reset browser storage to get a new anonymous account, so moderation and rate limits are not equivalent to verified identity.

The Free project includes shared Postgres storage and API usage, but Supabase may pause a project after a week of very low activity.
