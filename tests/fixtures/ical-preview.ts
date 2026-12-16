// Authored RFC text is independent of the product writer. Native documents
// contain more than one viewport so publication must retain the reading range.
export function calendarPreview(): Buffer {
  return Buffer.from([
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Berry//Calendar witness//EN', 'X-WR-CALNAME:Project schedule',
    'BEGIN:VTIMEZONE', 'TZID:Europe/London',
    'BEGIN:STANDARD', 'DTSTART:19701025T020000', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0000', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD',
    'BEGIN:DAYLIGHT', 'DTSTART:19700329T010000', 'TZOFFSETFROM:+0000', 'TZOFFSETTO:+0100', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT',
    'END:VTIMEZONE',
    ...Array.from({length: 24}, (_, index) => [
      'BEGIN:VEVENT', 'UID:event-' + (index + 1) + '@example.test', 'DTSTAMP:20261026T070000Z',
      'DTSTART;TZID=Europe/London:20261026T090000', 'DTEND;TZID=Europe/London:20261026T100000',
      'SUMMARY:Planning ' + (index + 1), 'RRULE:FREQ=WEEKLY;BYDAY=MO,WE', 'EXDATE;TZID=Europe/London:20261028T090000',
      'ATTENDEE;CN="Alice Example";PARTSTAT=ACCEPTED:mailto:alice@example.test',
      'DESCRIPTION:<img src="https://calendar.invalid/tracker.png">', 'X-VENDOR;X-FIELD="keep,parameter":retained-value',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'DESCRIPTION:Planning reminder', 'END:VALARM', 'END:VEVENT',
    ]).flat(),
    'END:VCALENDAR', '',
  ].join('\r\n'))
}

export function contactsPreview(): Buffer {
  return Buffer.from(Array.from({length: 24}, (_, index) => [
    'BEGIN:VCARD', 'VERSION:' + (index === 0 ? '3.0' : '4.0'), 'FN:Person ' + (index + 1), 'N:Example;Person ' + (index + 1) + ';;;',
    'item1.EMAIL;TYPE=work:person' + (index + 1) + '@example.test', 'item1.X-ABLABEL:Project',
    'TEL;TYPE=work:+1-555-0100', 'PHOTO;VALUE=uri:https://contacts.invalid/person.png',
    'X-VENDOR:Retained property', 'END:VCARD', '',
  ].join('\r\n')).join(''))
}
