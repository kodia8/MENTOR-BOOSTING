# MENTOR — Global Social Growth & Marketing Workspace

MENTOR combines a self-service marketing panel with a professional social media services agency workflow.

## Current build
- Responsive customer dashboard
- Customer registration and sign-in
- Password hashing, signed sessions and protected customer routes
- PostgreSQL user, order and support-request tables
- Social platform catalogue for Instagram, TikTok, YouTube, Facebook and X
- Agency services: profile audits, content calendars, brand starter kits, growth strategies, campaign setup consultations, creative design and performance reports
- Server-side price and quantity validation
- Customer order history and request tracking
- Customer support ticket submission and history
- Admin-only order queue and status updates
- Admin support inbox and ticket status updates
- Rate limits, security headers, bounded PostgreSQL connection pooling and a required strong JWT signing secret
- Database-aware health check at `/api/health` (returns HTTP 503 if PostgreSQL is unavailable)
- GitHub Actions workflow for backend syntax and package metadata checks (`npm run check`)
- Render Blueprint for the Node.js service and PostgreSQL database

## Run locally
1. Install Node.js 20+ and PostgreSQL.
2. Create a PostgreSQL database.
3. Configure `DATABASE_URL`, `JWT_SECRET` (at least 32 characters), `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
4. Run `npm install`.
5. Run `npm start`.
6. Open http://localhost:10000.

## Deploy on Render
1. Open Render and choose **New + → Blueprint**.
2. Select this GitHub repository: `kodia8/MENTOR-BOOSTING`.
3. Review the web service and PostgreSQL database in `render.yaml`.
4. During setup, provide `ADMIN_EMAIL` and a strong `ADMIN_PASSWORD` as secret environment values. Never put passwords in GitHub or chat.
5. Deploy and wait for the health check at `/api/health`.

The first administrator is created when the app starts if the configured admin email does not already exist. The admin password is set in Render's private environment settings, not in the website.

## Pricing, currencies and payments
The current catalogue prices are development examples in Kenyan shillings (KES). They must be reviewed and approved before customer launch. Multi-currency conversion and payment collection are not connected yet. Do not imply that a payment has been received or accept customer funds through this preview.

Before enabling payments, choose supported launch countries and currencies, register the business appropriately, and use a payment processor account legitimately owned and managed by the responsible adult/business operator. Never ask customers for social-media passwords, card PINs or mobile-money PINs.

## Service policy
MENTOR's service catalogue focuses on legitimate marketing work: planning, creative services, profile reviews, campaign advice and analytics reports. Automated fake engagement, spam, credential collection and unauthorised account activity are not implemented. Advertising campaign consultation fees do not include advertising spend.

## Production checklist
- Verify the service catalogue, prices, delivery commitments and business contact details.
- Add email verification and password reset.
- Add role-managed staff accounts and admin audit logs.
- Configure database backups, monitoring and recovery tests.
- Publish reviewed privacy, terms, acceptable-use and refund policies.
- Integrate only authorised service providers and a properly approved payment processor.
- Add real exchange-rate conversion before displaying non-KES converted prices.
- Review Render's current service and database limits/pricing before launch.

Never commit API keys, passwords, payment credentials or provider tokens to GitHub.
