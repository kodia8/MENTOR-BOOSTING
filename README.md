# MENTOR — Social Growth & Campaign Management

MENTOR is a responsive social media marketing workspace. This repository now contains a customer-facing dashboard and a Node.js/PostgreSQL API foundation.

## Built
- Responsive dashboard for desktop and mobile
- Customer registration and sign-in
- Secure password hashing and signed sessions
- PostgreSQL user and order tables
- Service catalogue with KES pricing and estimated delivery times
- Authenticated order submission and customer order history
- Admin-only order queue and status updates
- Request rate limits and security headers
- Render Blueprint for web service and PostgreSQL database

## Local setup
1. Install Node.js 20+ and PostgreSQL.
2. Create a PostgreSQL database.
3. Set `DATABASE_URL`, `JWT_SECRET`, `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
4. Run `npm install`.
5. Run `npm start`.
6. Open http://localhost:10000.

## Deploy on Render
1. Open Render and choose **New + → Blueprint**.
2. Select this GitHub repository: `kodia8/MENTOR-BOOSTING`.
3. Review the web service and PostgreSQL database in `render.yaml`.
4. During setup, provide `ADMIN_EMAIL` and a strong `ADMIN_PASSWORD` as secret environment values.
5. Deploy and wait for the health check at `/api/health`.

The first administrator is created when the app starts if the configured admin email does not already exist. Keep the admin password private. Do not share it in chat or commit it to GitHub.

## Service policy and payment status
The catalogue currently contains legitimate marketing support such as profile audits, content planning, channel optimisation and creative design. Automated fake engagement, spam, collection of social account passwords and unauthorised account activity are not implemented.

No payment gateway or third-party service provider is connected. Prices are sample catalogue prices for development and must be reviewed before public launch. Do not accept customer payments until a merchant-approved payment integration, refund process, business details, privacy policy and terms are ready.

## Production checklist
- Verify the service catalogue, prices, delivery commitments and business contact details.
- Add email verification and password reset.
- Add admin audit logs and controlled staff roles.
- Configure database backups, monitoring and recovery tests.
- Add privacy, terms, acceptable-use and refund pages.
- Integrate only authorised providers and a payment processor approved for your business.
- Review Render's current service and database limits/pricing before launch.

Never commit API keys, passwords, payment credentials or provider tokens to GitHub.
