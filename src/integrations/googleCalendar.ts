import { google, calendar_v3 } from 'googleapis';

export interface CalendarEvent {
  id: string;
  title: string;
  description?: string;
  startTime: string;
  endTime: string;
  attendees: string[];
  location?: string;
  htmlLink?: string;
}

export class GoogleCalendarService {
  private calendar: calendar_v3.Calendar;

  constructor() {
    this.calendar = google.calendar('v3');
  }

  /**
   * Create a new calendar event
   */
  async createEvent(accessToken: string, eventData: {
    title: string;
    description?: string;
    startTime: string;
    endTime: string;
    attendees?: string[];
    location?: string;
    timeZone?: string;
  }): Promise<CalendarEvent> {
    const auth = new google.auth.OAuth2();
    auth.setCredentials({ access_token: accessToken });

    const event: calendar_v3.Schema$Event = {
      summary: eventData.title,
      description: eventData.description,
      start: {
        dateTime: eventData.startTime,
        timeZone: eventData.timeZone || 'UTC',
      },
      end: {
        dateTime: eventData.endTime,
        timeZone: eventData.timeZone || 'UTC',
      },
      attendees: eventData.attendees?.map(email => ({ email })) || [],
      location: eventData.location,
      conferenceData: {
        createRequest: {
          requestId: `meet_${Date.now()}`,
          conferenceSolutionKey: {
            type: 'hangoutsMeet'
          }
        }
      }
    };

    try {
      const response = await this.calendar.events.insert({
        auth,
        calendarId: 'primary',
        requestBody: event,
        conferenceDataVersion: 1,
        sendUpdates: 'all' // Send email invitations to attendees
      });

      const createdEvent = response.data;
      
      return {
        id: createdEvent.id!,
        title: createdEvent.summary!,
        description: createdEvent.description || undefined,
        startTime: createdEvent.start!.dateTime!,
        endTime: createdEvent.end!.dateTime!,
        attendees: createdEvent.attendees?.map(a => a.email!) || [],
        location: createdEvent.location || undefined,
        htmlLink: createdEvent.htmlLink || undefined
      };
    } catch (error: any) {
      console.error('Google Calendar API error:', error);
      if (error.code === 401) {
        throw new Error('GOOGLE_TOKEN_EXPIRED');
      }
      throw new Error(`Failed to create calendar event: ${error.message}`);
    }
  }

  /**
   * Get available time slots (check busy times)
   */
  async getFreeBusy(accessToken: string, params: {
    timeMin: string;
    timeMax: string;
    calendars: string[];
  }) {
    const auth = new google.auth.OAuth2();
    auth.setCredentials({ access_token: accessToken });

    try {
      const response = await this.calendar.freebusy.query({
        auth,
        requestBody: {
          timeMin: params.timeMin,
          timeMax: params.timeMax,
          items: params.calendars.map(id => ({ id }))
        }
      });

      return response.data;
    } catch (error: any) {
      console.error('Google Calendar FreeBusy API error:', error);
      if (error.code === 401) {
        throw new Error('GOOGLE_TOKEN_EXPIRED');
      }
      throw new Error(`Failed to get calendar availability: ${error.message}`);
    }
  }

  /**
   * Search calendar events
   */
  async searchEvents(accessToken: string, params: {
    query?: string;
    timeMin?: string;
    timeMax?: string;
    maxResults?: number;
  }) {
    const auth = new google.auth.OAuth2();
    auth.setCredentials({ access_token: accessToken });

    try {
      const response = await this.calendar.events.list({
        auth,
        calendarId: 'primary',
        q: params.query,
        timeMin: params.timeMin,
        timeMax: params.timeMax,
        maxResults: params.maxResults || 50,
        singleEvents: true,
        orderBy: 'startTime'
      });

      return response.data.items?.map(event => ({
        id: event.id!,
        title: event.summary!,
        description: event.description,
        startTime: event.start!.dateTime || event.start!.date!,
        endTime: event.end!.dateTime || event.end!.date!,
        attendees: event.attendees?.map(a => a.email!) || [],
        location: event.location,
        htmlLink: event.htmlLink
      })) || [];
    } catch (error: any) {
      console.error('Google Calendar search API error:', error);
      if (error.code === 401) {
        throw new Error('GOOGLE_TOKEN_EXPIRED');
      }
      throw new Error(`Failed to search calendar events: ${error.message}`);
    }
  }
}
