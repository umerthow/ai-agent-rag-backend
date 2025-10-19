import { generateState } from './encryption';

export interface HubSpotOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface HubSpotTokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type: string;
  scope: string;
}

export interface HubSpotUserInfo {
  portalId?: number;
  appId?: number;
  userId?: number;
  user?: string;
  hubDomain?: string;
  scopes?: string[];
}

export class HubSpotOAuthService {
  private config: HubSpotOAuthConfig;
  private scopes: string[];

  constructor(config: HubSpotOAuthConfig) {
    this.config = config;
    // Essential scopes for HubSpot OAuth - removed 'social' scope that requires special permissions
    this.scopes = [
      'content','automation','timeline',
      'crm.objects.contacts.read',
      'crm.objects.contacts.write',
      'crm.objects.companies.read',
      'crm.objects.companies.write',
      'crm.objects.deals.read',
      'crm.objects.deals.write',
      'crm.lists.read',
      'crm.schemas.contacts.read',
      'crm.schemas.companies.read',
      'crm.schemas.deals.read'
    ];
    
    // Additional scopes you can add if your HubSpot account has access:
    // 'timeline' - Requires Marketing Hub Professional or higher
    // 'content' - Requires Marketing Hub Professional or higher  
    // 'social' - Requires Social Media Tools (not available in all plans)
    // 'automation' - Requires Marketing Hub Professional or higher
    // 'forms' - Usually available with Marketing Hub
    // 'tickets' - Requires Service Hub
    // 'files' - File manager access
    // 'communication_preferences.read' & 'communication_preferences.write'
  }

  generateAuthUrl(): { authUrl: string; state: string } {
    const state = generateState();
    const params = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      scope: this.scopes.join(' '),
      state,
    });

    const authUrl = `https://app.hubspot.com/oauth/authorize?${params.toString()}`;
    return { authUrl, state };
  }

  async exchangeCodeForTokens(code: string): Promise<HubSpotTokenResponse> {
    const response = await fetch('https://api.hubapi.com/oauth/v1/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        redirect_uri: this.config.redirectUri,
        code,
      }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(`HubSpot OAuth token exchange failed: ${(error as any).message || 'Unknown error'}`);
    }

    return response.json();
  }

  async refreshAccessToken(refreshToken: string): Promise<HubSpotTokenResponse> {
    const response = await fetch('https://api.hubapi.com/oauth/v1/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        refresh_token: refreshToken,
      }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(`HubSpot token refresh failed: ${(error as any).message || 'Unknown error'}`);
    }

    return response.json();
  }

  async getTokenInfo(accessToken: string): Promise<HubSpotUserInfo> {
    const response = await fetch('https://api.hubapi.com/oauth/v1/access-tokens/' + accessToken);

    if (!response.ok) {
      throw new Error('Failed to fetch HubSpot token info');
    }

    return response.json();
  }

  async revokeToken(token: string): Promise<void> {
    // HubSpot doesn't have a direct revoke endpoint, but tokens expire automatically
    // We can delete the stored credentials from our database instead
    console.log('HubSpot token revocation requested for token:', token.substring(0, 10) + '...');
  }

  // Contacts API methods
  async getContacts(accessToken: string, limit = 100, after?: string): Promise<any> {
    const url = new URL('https://api.hubapi.com/crm/v3/objects/contacts');
    url.searchParams.set('limit', limit.toString());
    url.searchParams.set('properties', 'email,firstname,lastname,company,phone,createdate,lastmodifieddate,notes_last_contacted,notes_last_activity_date,notes_next_activity_date,hubspot_owner_id,lifecyclestage,hs_lead_status');
    
    if (after) {
      url.searchParams.set('after', after);
    }

    const response = await fetch(url.toString(), {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`HubSpot API error: ${response.status} ${response.statusText}`, errorText);
      
      // If token is expired, throw a specific error that can be caught and handled
      if (response.status === 401) {
        const errorData = JSON.parse(errorText);
        if (errorData.category === 'EXPIRED_AUTHENTICATION') {
          throw new Error('HUBSPOT_TOKEN_EXPIRED');
        }
      }
      
      throw new Error(`Failed to fetch HubSpot contacts: ${response.status} ${response.statusText} - ${errorText}`);
    }

    return response.json();
  }

  async getContactWithDetails(accessToken: string, contactId: string): Promise<any> {
    const response = await fetch(
      `https://api.hubapi.com/crm/v3/objects/contacts/${contactId}?properties=email,firstname,lastname,company,phone,createdate,lastmodifieddate,notes_last_contacted,notes_last_activity_date,notes_next_activity_date,hubspot_owner_id,lifecyclestage,hs_lead_status`,
      {
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!response.ok) {
      throw new Error('Failed to fetch HubSpot contact');
    }

    return response.json();
  }

  async getContactNotes(accessToken: string, contactId: string): Promise<any> {
    const response = await fetch(
      `https://api.hubapi.com/crm/v3/objects/contacts/${contactId}/associations/notes`,
      {
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!response.ok) {
      throw new Error('Failed to fetch contact notes');
    }

    const associations = await response.json() as any;
    
    // Get detailed note information
    if (associations.results && associations.results.length > 0) {
      const noteIds = associations.results.map((assoc: any) => assoc.id);
      return this.getNotesByIds(accessToken, noteIds);
    }

    return { results: [] };
  }

  async getNotesByIds(accessToken: string, noteIds: string[]): Promise<any> {
    const response = await fetch('https://api.hubapi.com/crm/v3/objects/notes/batch/read', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        inputs: noteIds.map(id => ({ id })),
        properties: ['hs_note_body', 'hs_createdate', 'hs_lastmodifieddate', 'hubspot_owner_id'],
      }),
    });

    if (!response.ok) {
      throw new Error('Failed to fetch notes');
    }

    return response.json();
  }

  async getContactActivities(accessToken: string, contactId: string): Promise<any> {
    const response = await fetch(
      `https://api.hubapi.com/crm/v3/objects/contacts/${contactId}/associations/activities`,
      {
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!response.ok) {
      throw new Error('Failed to fetch contact activities');
    }

    return response.json();
  }

  async getDeals(accessToken: string, limit = 100, after?: string): Promise<any> {
    const url = new URL('https://api.hubapi.com/crm/v3/objects/deals');
    url.searchParams.set('limit', limit.toString());
    url.searchParams.set('properties', 'dealname,amount,dealstage,pipeline,createdate,closedate,dealtype,description,hubspot_owner_id');
    
    if (after) {
      url.searchParams.set('after', after);
    }

    const response = await fetch(url.toString(), {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      throw new Error('Failed to fetch HubSpot deals');
    }

    return response.json();
  }

  async searchContacts(accessToken: string, query: string, limit = 10): Promise<any> {
    const response = await fetch('https://api.hubapi.com/crm/v3/objects/contacts/search', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query,
        limit,
        properties: ['email', 'firstname', 'lastname', 'company', 'phone', 'createdate'],
      }),
    });

    if (!response.ok) {
      throw new Error('Failed to search HubSpot contacts');
    }

    return response.json();
  }

  async createContact(accessToken: string, contactData: any): Promise<any> {
    const response = await fetch('https://api.hubapi.com/crm/v3/objects/contacts', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        properties: contactData,
      }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(`Failed to create HubSpot contact: ${(error as any).message || 'Unknown error'}`);
    }

    return response.json();
  }

  async updateContact(accessToken: string, contactId: string, contactData: any): Promise<any> {
    const response = await fetch(`https://api.hubapi.com/crm/v3/objects/contacts/${contactId}`, {
      method: 'PATCH',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        properties: contactData,
      }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(`Failed to update HubSpot contact: ${(error as any).message || 'Unknown error'}`);
    }

    return response.json();
  }

  // Companies API methods
  async getCompanies(accessToken: string, limit = 10, after?: string): Promise<any> {
    const url = new URL('https://api.hubapi.com/crm/v3/objects/companies');
    url.searchParams.set('limit', limit.toString());
    url.searchParams.set('properties', 'name,domain,industry,city,state,country');
    
    if (after) {
      url.searchParams.set('after', after);
    }

    const response = await fetch(url.toString(), {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      throw new Error('Failed to fetch HubSpot companies');
    }

    return response.json();
  }

  // Timeline events (activities)
  async getTimelineEvents(accessToken: string, objectType: string, objectId: string): Promise<any> {
    const response = await fetch(
      `https://api.hubapi.com/crm/v3/timeline/events?objectType=${objectType}&objectId=${objectId}`,
      {
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!response.ok) {
      throw new Error('Failed to fetch HubSpot timeline events');
    }

    return response.json();
  }

  async createTimelineEvent(accessToken: string, eventData: any): Promise<any> {
    const response = await fetch('https://api.hubapi.com/crm/v3/timeline/events', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(eventData),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(`Failed to create HubSpot timeline event: ${(error as any).message || 'Unknown error'}`);
    }

    return response.json();
  }

  async createNote(accessToken: string, contactId: string, noteBody: string): Promise<any> {
    const response = await fetch('https://api.hubapi.com/crm/v3/objects/notes', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        properties: {
          hs_note_body: noteBody,
        },
        associations: [
          {
            to: {
              id: contactId
            },
            types: [
              {
                associationCategory: 'HUBSPOT_DEFINED',
                associationTypeId: 202 // Contact to Note association
              }
            ]
          }
        ]
      }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(`Failed to create HubSpot note: ${(error as any).message || 'Unknown error'}`);
    }

    return response.json();
  }
}
