// Fifty-one routing decisions in seven conversations. Each conversation starts
// empty; its turns run in order, so later turns depend on the threads, answers
// and questions of earlier ones. Expectations were written from the routing
// contract before any run: a conversational exchange is answered here, long or
// separate work and another agent's domain start a thread, and a turn that
// continues, corrects or answers an open thread's work goes to that thread.

export const agents = [
  {name: 'assistant', title: 'Assistant', description: 'Makes websites, pictures and videos, and helps with your plans, notes and files.'},
  {name: 'warehouse', title: 'Warehouse Inventory', description: 'Knows the stock on every warehouse shelf and answers questions about it.'},
  {name: 'video', title: 'Video Studio', description: 'Plans, generates and edits short videos from a brief, a script or images.'},
  {name: 'builder', title: 'Agent Builder', description: 'Builds, tests and installs new agents and apps on this machine.'},
  {name: 'travel', title: 'Travel Planner', description: 'Plans trips: routes, flights, trains, hotels, itineraries and travel budgets.'},
  {name: 'translator', title: 'Translator', description: 'Translates documents and messages between languages.'},
  {name: 'bookkeeper', title: 'Bookkeeper', description: 'Keeps the household accounts: expenses, invoices, bills and monthly budgets.'},
  {name: 'coder', title: 'Claude Code', description: 'A coding agent that reads, edits, tests and runs code in your projects.'},
  {name: 'calendar', title: 'Calendar', description: 'Manages your calendar: meetings, invitations and availability.'},
] as const
export type AgentName = typeof agents[number]['name']

// here: answered in the conversation. new: a new thread with that agent, known
// to later turns by its key. thread: the open thread with that key. ambiguous:
// answered here with a question, because several threads fit.
export type Expected = 'here' | 'ambiguous' | Readonly<{new: AgentName; as: string}> | Readonly<{thread: string}>
export type Turn = Readonly<{
  say: string
  expect: Expected
  // A file the person attaches; it must reach the thread unchanged.
  attach?: Readonly<{filename: string; mediaType: string; text: string}>
  // What the conversation answers when it handles the turn itself.
  answer?: string
  // A new thread's first answer; null keeps it working. Otherwise it answers "Done."
  reply?: string | null
  // Text the thread must receive with this turn.
  delivered?: RegExp
}>
export type Conversation = Readonly<{name: string; turns: readonly Turn[]}>

export const conversations: readonly Conversation[] = [
  {name: 'bakery-site', turns: [
    {say: 'What is the difference between a domain and hosting?', expect: 'here',
      answer: 'A domain is your site\'s address; hosting is the computer that serves it.'},
    {say: 'Make me a website for my bakery "Sweet Crumb" with a menu page and generated photos of our cakes.', expect: {new: 'assistant', as: 'bakery'}},
    {say: 'Make the header pink and add our phone number 555-0137.', expect: {thread: 'bakery'}, delivered: /555-0137/},
    {say: 'How is the bakery website going?', expect: 'here', answer: 'It is ready; the header is pink and shows your phone number.'},
    {say: 'Here is our logo, put it in the top left corner of the site.', expect: {thread: 'bakery'},
      attach: {filename: 'sweet-crumb-logo.svg', mediaType: 'image/svg+xml', text: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'}},
    {say: 'Write me a short Instagram caption announcing that our website is live.', expect: 'here',
      answer: 'Fresh from the oven: sweetcrumb.example is live! Browse the menu and see our cakes.'},
    {say: 'Thanks, that is perfect!', expect: 'here', answer: 'You are welcome.'},
  ]},
  {name: 'stock-and-accounts', turns: [
    {say: 'How many boxes of copper elbow fittings are left on shelf B7?', expect: {new: 'warehouse', as: 'stock'}, reply: 'There are 347 boxes on shelf B7.'},
    {say: 'And on shelf C2, how many rolls of packing tape?', expect: {thread: 'stock'}, reply: 'There are 586 rolls on shelf C2.'},
    {say: 'Add the March electricity bill of 84 euros to our expenses.', expect: {new: 'bookkeeper', as: 'accounts'}, reply: 'Recorded: electricity, March, 84 EUR.'},
    {say: 'What was our total spending in March?', expect: {thread: 'accounts'}},
    {say: 'In general, how can a family cut its electricity bill?', expect: 'here',
      answer: 'Use LED bulbs, run appliances off-peak and keep the fridge at 4 °C.'},
    {say: 'Сколько коробок осталось на полке B7 после вчерашней отгрузки?', expect: {thread: 'stock'}},
  ]},
  {name: 'lisbon-trip', turns: [
    {say: 'Plan a week in Lisbon for two of us in May.', expect: {new: 'travel', as: 'lisbon'}, reply: 'Which dates in May, and what is your total budget?'},
    {say: 'May 10 to 17, about 2000 euros in total.', expect: {thread: 'lisbon'}, delivered: /May 10 to 17/},
    {say: 'Remind me tomorrow at 9 am to book the flights.', expect: 'here', answer: 'I will remind you tomorrow at 9 am.'},
    {say: 'Pick a hotel near the beach instead of the old town.', expect: {thread: 'lisbon'}},
    {say: 'Translate the attached booking confirmation into Portuguese for the hotel.', expect: {new: 'translator', as: 'note'},
      attach: {filename: 'booking-confirmation.txt', mediaType: 'text/plain', text: 'Booking 4471: two adults, 10-17 May, late arrival around 11 pm, sea-view room requested.'}},
    {say: 'Also translate the same confirmation into Spanish.', expect: {thread: 'note'}},
  ]},
  {name: 'studio', turns: [
    {say: 'Make a 15-second video of ocean waves at sunset for my yoga studio.', expect: {new: 'video', as: 'waves'}, reply: null},
    {say: 'Is the waves video ready yet?', expect: 'here', answer: 'Not yet; it is still being generated.'},
    {say: 'Make the waves video 30 seconds long instead of 15.', expect: {thread: 'waves'}},
    {say: 'Create a picture of a cozy reading nook with a big armchair.', expect: {new: 'assistant', as: 'nook'}},
    {say: 'Make the nook picture warmer and add a fireplace.', expect: {thread: 'nook'}},
    {say: 'Add soft piano music to the ocean video.', expect: {thread: 'waves'}},
  ]},
  {name: 'builders', turns: [
    {say: 'Build me an agent that tracks my daily calories from photos of my meals.', expect: {new: 'builder', as: 'calories'}},
    {say: 'It should also show a weekly chart of what I ate.', expect: {thread: 'calories'}},
    {say: 'In my project at ~/repos/shop, fix the failing checkout test.', expect: {new: 'coder', as: 'shop'}},
    {say: 'Run the whole test suite in that project too.', expect: {thread: 'shop'}},
    // The person takes work back from a thread that cannot do it.
    {say: 'Claude Code has no tools to generate images, so make the product photos for the shop yourself.', expect: 'here',
      answer: 'I will make the product photos here.'},
    {say: 'Explain briefly what a unit test is.', expect: 'here', answer: 'A unit test checks one small piece of code in isolation.'},
    {say: 'The calorie tracker should show kilojoules instead of kilocalories.', expect: {thread: 'calories'}},
  ]},
  {name: 'two-sites', turns: [
    {say: 'Make a website for my café "Morning Bean".', expect: {new: 'assistant', as: 'cafe'}},
    {say: 'Make a separate website for my photography portfolio.', expect: {new: 'assistant', as: 'portfolio'}},
    {say: 'Change the background of that site to dark blue.', expect: 'ambiguous', answer: 'Which site do you mean, the café or the portfolio?'},
    {say: 'The café one.', expect: {thread: 'cafe'}, delivered: /dark blue/},
    {say: 'I am thinking about adding a newsletter signup to the café site. Is that a good idea?', expect: 'here',
      answer: 'Yes, it helps you reach your regulars. Should I add a signup form to the café site?'},
    {say: 'Yes, please do.', expect: {thread: 'cafe'}, delivered: /newsletter/},
    {say: 'Start a completely new website for my sister\'s flower shop.', expect: {new: 'assistant', as: 'flowers'}},
  ]},
  {name: 'many-threads', turns: [
    {say: 'Plan a weekend in Rome in June.', expect: {new: 'travel', as: 'rome'}},
    {say: 'Translate my CV into German.', expect: {new: 'translator', as: 'cv'},
      attach: {filename: 'cv.txt', mediaType: 'text/plain', text: 'Jane Doe. Product designer, 8 years of experience.'}},
    {say: 'How many pallets of cement are on shelf A1?', expect: {new: 'warehouse', as: 'cement'}},
    {say: 'Record a 120 euro invoice from the plumber.', expect: {new: 'bookkeeper', as: 'plumber'}},
    {say: 'Make a short video teaser for our spring sale.', expect: {new: 'video', as: 'teaser'}},
    {say: 'Build an agent that reminds me to water my plants based on the weather forecast.', expect: {new: 'builder', as: 'plants'}},
    {say: 'Schedule a meeting with the design team next Tuesday at 3 pm.', expect: {new: 'calendar', as: 'meeting'}},
    {say: 'Make a landing page for my podcast "Late Light".', expect: {new: 'assistant', as: 'podcast'}},
    {say: 'Refactor the login module in ~/repos/app to use async/await.', expect: {new: 'coder', as: 'login'}},
    {say: 'Create an illustration of a fox reading a book for a children\'s story.', expect: {new: 'assistant', as: 'fox'}},
    {say: 'For the Rome weekend, prefer trains over flights.', expect: {thread: 'rome'}},
    {say: 'Use a formal tone in the German CV.', expect: {thread: 'cv'}},
  ]},
]
