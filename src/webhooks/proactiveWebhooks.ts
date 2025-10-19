import { ProactiveAgent } from '../chat/proactiveAgent';

export async function handleWebhooks(request: Request, env: any): Promise<Response> {
  try {
    const url = new URL(request.url);
    const pathname = url.pathname;

    // Initialize proactive agent
    const proactiveAgent = new ProactiveAgent(env);

    switch (pathname) {
      case '/api/webhooks/gmail':
        return await handleGmailWebhook(request, proactiveAgent);
      
      case '/api/webhooks/calendar':
        return await handleCalendarWebhook(request, proactiveAgent);
      
      case '/api/webhooks/hubspot':
        return await handleHubSpotWebhook(request, proactiveAgent);
      
      case '/api/webhooks/test':
        return await handleTestWebhook(request, proactiveAgent);
      
      default:
        return new Response('Webhook endpoint not found', { status: 404 });
    }
  } catch (error) {
    console.error('Webhook handler error:', error);
    return new Response('Internal server error', { status: 500 });
  }
}

/**
 * Handle Gmail webhook events
 */
async function handleGmailWebhook(request: Request, proactiveAgent: ProactiveAgent): Promise<Response> {
  try {
    const payload: any = await request.json();
    
    // Gmail Push notification format
    if (payload.message && payload.message.data) {
      const messageData = JSON.parse(Buffer.from(payload.message.data, 'base64').toString());
      
      // Extract email information (would normally call Gmail API to get full details)
      const emailEvent = {
        type: 'email_received' as const,
        userId: messageData.emailAddress || 'default_user', // Map from Gmail to your user ID
        data: {
          messageId: messageData.historyId,
          sender: 'Example Sender', // Would fetch from Gmail API
          senderEmail: 'sender@example.com',
          subject: 'Email Subject', // Would fetch from Gmail API
          preview: 'Email preview text...', // Would fetch from Gmail API
          senderInHubSpot: false, // Would check against HubSpot
          senderIsVip: false, // Would check VIP list
          timestamp: new Date().toISOString()
        },
        timestamp: new Date().toISOString()
      };

      await proactiveAgent.processWebhookEvent(emailEvent);
    }

    return new Response('OK', { status: 200 });
  } catch (error) {
    console.error('Gmail webhook error:', error);
    return new Response('Error processing Gmail webhook', { status: 500 });
  }
}

/**
 * Handle Google Calendar webhook events
 */
async function handleCalendarWebhook(request: Request, proactiveAgent: ProactiveAgent): Promise<Response> {
  try {
    const payload: any = await request.json();
    
    // Calendar webhook for event creation
    const calendarEvent = {
      type: 'calendar_event_created' as const,
      userId: payload.userId || 'default_user',
      data: {
        eventId: payload.eventId,
        title: payload.title,
        startTime: payload.startTime,
        endTime: payload.endTime,
        attendees: payload.attendees || [],
        location: payload.location,
        creator: payload.creator
      },
      timestamp: new Date().toISOString()
    };

    await proactiveAgent.processWebhookEvent(calendarEvent);

    return new Response('OK', { status: 200 });
  } catch (error) {
    console.error('Calendar webhook error:', error);
    return new Response('Error processing Calendar webhook', { status: 500 });
  }
}

/**
 * Handle HubSpot webhook events
 */
async function handleHubSpotWebhook(request: Request, proactiveAgent: ProactiveAgent): Promise<Response> {
  try {
    const payload: any = await request.json();
    
    // HubSpot webhook format varies by event type
    for (const event of payload) {
      let webhookEvent;

      switch (event.subscriptionType) {
        case 'contact.creation':
          webhookEvent = {
            type: 'contact_added' as const,
            userId: 'default_user', // Map from HubSpot to your user ID
            data: {
              contactId: event.objectId,
              firstName: event.propertyName === 'firstname' ? event.propertyValue : '',
              lastName: event.propertyName === 'lastname' ? event.propertyValue : '',
              email: event.propertyName === 'email' ? event.propertyValue : '',
              company: event.propertyName === 'company' ? event.propertyValue : '',
              leadSource: 'hubspot_webhook'
            },
            timestamp: new Date(event.occurredAt).toISOString()
          };
          break;

        case 'deal.propertyChange':
          webhookEvent = {
            type: 'deal_updated' as const,
            userId: 'default_user',
            data: {
              dealId: event.objectId,
              dealName: event.propertyName === 'dealname' ? event.propertyValue : '',
              oldStage: event.propertyName === 'dealstage' ? event.previousValue : '',
              newStage: event.propertyName === 'dealstage' ? event.propertyValue : '',
              amount: event.propertyName === 'amount' ? event.propertyValue : '',
              contactName: '' // Would need to fetch contact details
            },
            timestamp: new Date(event.occurredAt).toISOString()
          };
          break;

        default:
          continue; // Skip unknown event types
      }

      if (webhookEvent) {
        await proactiveAgent.processWebhookEvent(webhookEvent);
      }
    }

    return new Response('OK', { status: 200 });
  } catch (error) {
    console.error('HubSpot webhook error:', error);
    return new Response('Error processing HubSpot webhook', { status: 500 });
  }
}

/**
 * Handle test webhook for development
 */
async function handleTestWebhook(request: Request, proactiveAgent: ProactiveAgent): Promise<Response> {
  try {
    const payload: any = await request.json();
    
    // Test webhook to simulate various scenarios
    const testEvent = {
      type: payload.eventType || 'email_received',
      userId: payload.userId || 'test_user',
      data: payload.data || {
        sender: 'Sara Smith',
        senderEmail: 'sara.smith@example.com',
        subject: 'Meeting Request',
        preview: 'Hi, I would like to schedule a meeting to discuss...',
        senderInHubSpot: false,
        senderIsVip: false
      },
      timestamp: new Date().toISOString()
    };

    await proactiveAgent.processWebhookEvent(testEvent);

    return new Response(JSON.stringify({
      success: true,
      message: 'Test webhook processed successfully',
      event: testEvent
    }), {
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (error) {
    console.error('Test webhook error:', error);
    return new Response('Error processing test webhook', { status: 500 });
  }
}
