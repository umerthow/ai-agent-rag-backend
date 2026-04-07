# Webhook Setup & Configuration 🔗

## Overview

This system supports real-time webhooks from Google Calendar and HubSpot to trigger automated workflows. When events occur (contact created, calendar event updated), webhooks notify your AI system to execute automated actions like sending emails, creating tasks, or updating records.

## Google Calendar Webhooks

### 1. Google Cloud Console Setup

1. **Go to Google Cloud Console**: <https://console.cloud.google.com/>
2. **Enable APIs**:
   - Google Calendar API
   - Gmail API (for sending emails)
3. **Create OAuth 2.0 Credentials**:
   - Application Type: Web Application
   - Authorized redirect URIs: `https://your-worker.your-subdomain.workers.dev/auth/google/callback`
   - Authorized origins: `https://your-worker.your-subdomain.workers.dev`

### 2. Calendar Push Notifications Setup

```bash
# Set up webhook endpoint in your environment
GOOGLE_WEBHOOK_URL=https://your-worker.your-subdomain.workers.dev/webhooks/google/calendar
GOOGLE_WEBHOOK_SECRET=your_webhook_verification_secret
```

### 3. Register Webhook with Google

```javascript
// Example: Register calendar watch request
POST https://www.googleapis.com/calendar/v3/calendars/primary/events/watch
Authorization: Bearer YOUR_ACCESS_TOKEN
Content-Type: application/json

{
  "id": "unique-channel-id",
  "type": "web_hook",
  "address": "https://your-worker.your-subdomain.workers.dev/webhooks/google/calendar",
  "token": "your_webhook_verification_secret"
}
```

### 4. What Triggers Google Webhooks

- ✅ **New calendar events created**
- ✅ **Calendar events updated**
- ✅ **Calendar events deleted**
- ✅ **Attendee responses changed**

### 5. Automated Actions

When Google sends a webhook, your AI system will:

- **Meeting Created**: Send confirmation emails to all attendees
- **Meeting Updated**: Send update notifications
- **Meeting Cancelled**: Send cancellation notices
- **RSVP Changes**: Update attendee lists and notify organizer

## HubSpot Webhooks

### 1. HubSpot App Setup

1. **Go to HubSpot Developer Account**: <https://developers.hubspot.com/>
2. **Create Private App**:
   - Scopes needed: `crm.objects.contacts.read`, `crm.objects.contacts.write`
   - Webhook URL: `https://your-worker.your-subdomain.workers.dev/webhooks/hubspot`

### 2. Webhook Configuration in HubSpot

```bash
# Environment variables needed
HUBSPOT_WEBHOOK_URL=https://your-worker.your-subdomain.workers.dev/webhooks/hubspot
HUBSPOT_WEBHOOK_SECRET=your_hubspot_webhook_secret
```

### 3. Configure Webhook Subscriptions

In your HubSpot app settings, add these webhook subscriptions:

**Contact Events:**

```json
{
  "subscriptionDetails": {
    "subscriptionType": "contact.creation",
    "propertyName": "contact"
  },
  "webhook": {
    "targetUrl": "https://your-worker.your-subdomain.workers.dev/webhooks/hubspot",
    "maxConcurrentRequests": 5
  }
}
```

**Deal Events:**

```json
{
  "subscriptionDetails": {
    "subscriptionType": "deal.creation",
    "propertyName": "deal"
  },
  "webhook": {
    "targetUrl": "https://your-worker.your-subdomain.workers.dev/webhooks/hubspot",
    "maxConcurrentRequests": 5
  }
}
```

### 4. What Triggers HubSpot Webhooks

- ✅ **New contacts created**
- ✅ **Contact information updated**
- ✅ **New deals created**
- ✅ **Deal stage changes**
- ✅ **Company records updated**

### 5. Automated Actions

When HubSpot sends a webhook, your AI system will:

- **Contact Created**: Send welcome email to new client
- **Deal Created**: Notify sales team and create follow-up tasks
- **Contact Updated**: Update internal records and sync with calendar
- **Deal Won**: Send congratulations and onboarding materials

## Webhook Security & Verification

### 1. Google Webhook Verification

```javascript
// Your webhook endpoint verifies Google signatures
const signature = request.headers.get('x-goog-channel-token');
if (signature !== process.env.GOOGLE_WEBHOOK_SECRET) {
  return new Response('Unauthorized', { status: 401 });
}
```

### 2. HubSpot Webhook Verification

```javascript
// HubSpot sends SHA256 hash in headers
const hubspotSignature = request.headers.get('x-hubspot-signature');
const expectedSignature = crypto
  .createHmac('sha256', process.env.HUBSPOT_WEBHOOK_SECRET)
  .update(requestBody)
  .digest('hex');
```

## Testing Webhooks

### 1. Local Development with ngrok

```bash
# Install ngrok for local testing
npm install -g ngrok

# Expose local development server
ngrok http 8787

# Use the ngrok URL in your webhook configurations
# Example: https://abc123.ngrok.io/webhooks/google/calendar
```

### 2. Webhook Testing Tools

- **Google**: Use Google Cloud Console API Explorer
- **HubSpot**: Use HubSpot's webhook testing interface
- **Manual Testing**: Send POST requests with proper signatures

### 3. Debug Webhook Issues

```bash
# Check webhook logs in Cloudflare Workers
wrangler tail

# Look for these log patterns:
# "🔗 WEBHOOK RECEIVED: google/calendar"
# "🔗 WEBHOOK RECEIVED: hubspot"
# "✅ WEBHOOK PROCESSED SUCCESSFULLY"
# "❌ WEBHOOK ERROR: [error details]"
```

## Production Deployment Checklist

### Before Going Live:

- [ ] **SSL Certificate**: Ensure your Cloudflare Worker has valid HTTPS
- [ ] **Environment Variables**: All webhook secrets properly configured
- [ ] **OAuth Scopes**: Google and HubSpot apps have correct permissions
- [ ] **Rate Limits**: Configure appropriate webhook concurrency limits
- [ ] **Error Handling**: Test webhook failure scenarios
- [ ] **Monitoring**: Set up alerts for webhook failures

### Webhook URLs for Production:

```bash
# Google Calendar Webhooks
https://your-worker.your-subdomain.workers.dev/webhooks/google/calendar

# HubSpot Webhooks  
https://your-worker.your-subdomain.workers.dev/webhooks/hubspot

# Generic Webhook Endpoint
https://your-worker.your-subdomain.workers.dev/webhooks/generic
```

## Troubleshooting Common Issues

### 1. Webhook Not Receiving Events

- **Check URL**: Ensure webhook URL is publicly accessible
- **Verify SSL**: Must use HTTPS with valid certificate
- **Check Signatures**: Webhook signature verification might be failing
- **Rate Limits**: Too many concurrent requests might be blocked

### 2. Automated Actions Not Triggering

- **User Context**: Ensure user is properly authenticated
- **OAuth Tokens**: Check if tokens are expired and need refresh
- **Workflow Rules**: Verify automated workflow rules are properly configured
- **Permissions**: Check if service accounts have required permissions

### 3. Email Automation Issues

- **Gmail API**: Ensure Gmail API is enabled with proper scopes
- **Send Limits**: Check if hitting daily send limits
- **Templates**: Verify email templates are properly formatted
- **Recipients**: Check if recipient email addresses are valid
