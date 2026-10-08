// Deliberate multilingual test data. Product copy and evaluation diagnostics stay
// English; escaped Russian passages and questions exercise actual UTF-8 retrieval.
export const recallQualityCorpus = [
  {id: 'cedar-launch', text: 'The Cedar release was moved from Monday to Thursday because the mobile accessibility review is still open.', origin: 'Release meeting'},
  {id: 'juniper-launch', text: 'Juniper is a separate release. Its public launch remains on Monday and the accessibility review is complete.', origin: 'Release meeting'},
  {id: 'bike-access', text: 'Residents leave bicycles in the locked courtyard shed. The caretaker lends its key at the reception desk.', origin: 'Building handbook'},
  {id: 'car-parking', text: 'Visitor cars use the underground garage. Reception validates the parking ticket before departure.', origin: 'Building handbook'},
  {id: 'invoice-deadline', text: 'Consultant invoices must reach finance by the fifth working day of the following month. Attach the signed delivery note.', origin: 'Finance handbook'},
  {id: 'travel-claim', text: 'Travel reimbursements require train receipts and manager approval. Submit the claim within thirty days of returning.', origin: 'Finance handbook'},
  {id: 'backup-window', text: '\u0420\u0435\u0437\u0435\u0440\u0432\u043d\u044b\u0435 \u043a\u043e\u043f\u0438\u0438 \u0431\u0430\u0437\u044b \u0434\u0430\u043d\u043d\u044b\u0445 \u0441\u043e\u0437\u0434\u0430\u044e\u0442\u0441\u044f \u0435\u0436\u0435\u0434\u043d\u0435\u0432\u043d\u043e \u0432 \u0442\u0440\u0438 \u0447\u0430\u0441\u0430 \u043d\u043e\u0447\u0438. \u0421\u0440\u043e\u043a \u0445\u0440\u0430\u043d\u0435\u043d\u0438\u044f \u2014 \u0447\u0435\u0442\u044b\u0440\u043d\u0430\u0434\u0446\u0430\u0442\u044c \u0434\u043d\u0435\u0439.', origin: 'Operations handbook'},
  {id: 'log-retention', text: 'Application request logs are kept for seven days. Logs contain operational diagnostics and are not database backups.', origin: 'Operations handbook'},
  {id: 'library-collection', text: '\u0417\u0430\u0431\u0440\u0430\u0442\u044c \u0437\u0430\u043a\u0430\u0437\u0430\u043d\u043d\u044b\u0435 \u043a\u043d\u0438\u0433\u0438 \u043c\u043e\u0436\u043d\u043e \u043d\u0430 \u0432\u0442\u043e\u0440\u043e\u043c \u044d\u0442\u0430\u0436\u0435 \u0431\u0438\u0431\u043b\u0438\u043e\u0442\u0435\u043a\u0438 \u043f\u043e\u0441\u043b\u0435 \u043f\u043e\u043b\u0443\u0447\u0435\u043d\u0438\u044f \u0443\u0432\u0435\u0434\u043e\u043c\u043b\u0435\u043d\u0438\u044f. \u041d\u0443\u0436\u0435\u043d \u0447\u0438\u0442\u0430\u0442\u0435\u043b\u044c\u0441\u043a\u0438\u0439 \u0431\u0438\u043b\u0435\u0442.', origin: 'Library notice'},
  {id: 'library-return', text: 'Return borrowed books through the ground-floor slot, which remains open after the library closes.', origin: 'Library notice'},
  {id: 'printer-help', text: '\u0415\u0441\u043b\u0438 \u043f\u0440\u0438\u043d\u0442\u0435\u0440 \u0437\u0430\u0436\u0435\u0432\u0430\u043b \u0431\u0443\u043c\u0430\u0433\u0443, \u043e\u0442\u043a\u0440\u043e\u0439\u0442\u0435 \u0437\u0430\u0434\u043d\u044e\u044e \u043a\u0440\u044b\u0448\u043a\u0443 \u0438 \u0430\u043a\u043a\u0443\u0440\u0430\u0442\u043d\u043e \u0432\u044b\u043d\u044c\u0442\u0435 \u0437\u0430\u0441\u0442\u0440\u044f\u0432\u0448\u0438\u0439 \u043b\u0438\u0441\u0442. \u041d\u0435 \u0442\u044f\u043d\u0438\u0442\u0435 \u0435\u0433\u043e \u0447\u0435\u0440\u0435\u0437 \u043f\u043e\u0434\u0430\u044e\u0449\u0438\u0439 \u043b\u043e\u0442\u043e\u043a.', origin: 'Printer manual'},
  {id: 'scanner-help', text: 'For scanning a contract, place the signed page face down on the glass and choose PDF output. Do not use the printer paper tray.', origin: 'Scanner manual'},
] as const

// Labels and criteria are fixed before running a model. They are not tuned to
// observed scores. Cosine is not a relevance probability or an absence detector.
export const recallQualityQueries = [
  {id: 'en-paraphrase', query: 'Why did Cedar slip, and what is its new shipping day?', relevant: ['cedar-launch'], group: 'en'},
  {id: 'ru-to-en', query: '\u0413\u0434\u0435 \u0436\u0438\u043b\u044c\u0446\u0430\u043c \u0432\u0437\u044f\u0442\u044c \u043a\u043b\u044e\u0447, \u0447\u0442\u043e\u0431\u044b \u0443\u0431\u0440\u0430\u0442\u044c \u0432\u0435\u043b\u043e\u0441\u0438\u043f\u0435\u0434 \u0432 \u0437\u0430\u043f\u0435\u0440\u0442\u043e\u0435 \u043f\u043e\u043c\u0435\u0449\u0435\u043d\u0438\u0435?', relevant: ['bike-access'], group: 'ru'},
  {id: 'invoice-paraphrase', query: 'What supporting document and monthly cutoff apply when a contractor asks to be paid?', relevant: ['invoice-deadline'], group: 'en'},
  {id: 'ru-paraphrase', query: '\u041a\u0430\u043a \u0434\u043e\u043b\u0433\u043e \u043c\u044b \u0434\u0435\u0440\u0436\u0438\u043c \u0431\u044d\u043a\u0430\u043f\u044b \u0411\u0414 \u0438 \u043a\u043e\u0433\u0434\u0430 \u043e\u043d\u0438 \u0434\u0435\u043b\u0430\u044e\u0442\u0441\u044f?', relevant: ['backup-window'], group: 'ru'},
  {id: 'en-to-ru', query: 'When does the database backup run, and how long are copies retained?', relevant: ['backup-window'], group: 'en'},
  {id: 'library-paraphrase', query: '\u041a\u0443\u0434\u0430 \u0438\u0434\u0442\u0438 \u0437\u0430 \u043a\u043d\u0438\u0433\u0430\u043c\u0438, \u043a\u043e\u0442\u043e\u0440\u044b\u0435 \u044f \u0437\u0430\u0440\u0430\u043d\u0435\u0435 \u0437\u0430\u0431\u0440\u043e\u043d\u0438\u0440\u043e\u0432\u0430\u043b?', relevant: ['library-collection'], group: 'ru'},
  {id: 'printer-crosslingual', query: 'How should I remove a sheet stuck inside the printer?', relevant: ['printer-help'], group: 'en'},
  {id: 'travel-crosslingual', query: '\u041a\u0430\u043a\u0438\u0435 \u0434\u043e\u043a\u0443\u043c\u0435\u043d\u0442\u044b \u043d\u0443\u0436\u043d\u044b \u0434\u043b\u044f \u0432\u043e\u0437\u043c\u0435\u0449\u0435\u043d\u0438\u044f \u043a\u043e\u043c\u0430\u043d\u0434\u0438\u0440\u043e\u0432\u043e\u0447\u043d\u044b\u0445 \u0440\u0430\u0441\u0445\u043e\u0434\u043e\u0432?', relevant: ['travel-claim'], group: 'ru'},
  {id: 'unrelated-science', query: 'What is the viscosity of liquid helium near the superfluid transition?', relevant: [], group: 'unrelated'},
  {id: 'unrelated-geography', query: '\u041a\u0430\u043a\u0430\u044f \u0432\u044b\u0441\u043e\u0442\u0430 \u0432\u0443\u043b\u043a\u0430\u043d\u0430 \u041a\u0438\u043b\u0438\u043c\u0430\u043d\u0434\u0436\u0430\u0440\u043e?', relevant: [], group: 'unrelated'},
] as const

export const recallQualityCriteria = {topK: 3, minimumTopOne: 0.75, minimumTopThree: 1, maximumShuffledTopOne: 0.25} as const
