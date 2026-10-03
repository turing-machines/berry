const steps = [
  {
    label: 'THE BRIEF',
    team: { title: 'The coordinator receives the request.', text: 'It decides how to split the job between the writer, builder and reviewer.', active: ['team-coordinator'] },
    flow: { title: 'One agent receives the same request.', text: 'Its internal process already connects building, independent checking and a decision about the result.', active: [] },
    insight: 'The difference starts with how the work is organized.'
  },
  {
    label: 'BUILD',
    team: { title: 'The coordinator briefs the specialists.', text: 'The writer creates the page copy. The builder implements the booking page. Each works from its role prompt and assigned task.', active: ['team-writer', 'team-builder'] },
    flow: { title: 'The build stage creates a candidate.', text: 'Its focused prompt and tools serve this stage. The process carries the original goal and candidate into the check stage.', active: ['flow-build'] },
    insight: 'A role names a specialist. A stage also has a defined place in the process.'
  },
  {
    label: 'CHECK',
    team: { title: 'The coordinator requests a review.', text: 'The reviewer tries two bookings for the same slot and reports a defect. The coordinator interprets the report and chooses the follow-up.', active: ['team-reviewer', 'team-coordinator'] },
    flow: { title: 'Independent checking is a connected stage.', text: 'The checker tries the same journey and records the defect. A separate decision stage receives the goal, candidate and observations.', active: ['flow-check'] },
    insight: 'In the composition, the check is part of the declared route to delivery.'
  },
  {
    label: 'REPAIR',
    team: { title: 'The coordinator sends the job back.', text: 'It asks the builder to fix double booking, passes along the feedback, and arranges another review.', active: ['team-coordinator', 'team-builder'] },
    flow: { title: '“Revise” has a defined destination.', text: 'The decision routes the candidate and observations back to Build. The repaired candidate goes through Check again.', active: ['flow-decide', 'repair-loop'] },
    insight: 'The repair path is part of the agent’s design and can be tested directly.'
  },
  {
    label: 'DELIVER',
    team: { title: 'The coordinator delivers the result.', text: 'After the new review, it decides the combined work is ready and hands the result back to the user.', active: ['team-coordinator'] },
    flow: { title: 'Acceptance opens the delivery path.', text: 'After rechecking, an accepted decision routes the exact proposed result to delivery. If evidence is missing, the process can return to Check.', active: ['flow-decide', 'flow-deliver'] },
    insight: 'An explicit process makes the route inspectable. Its quality still needs evidence.'
  }
];

let current = 0;
let timer = null;
const byId = id => document.getElementById(id);
const tabs = [...document.querySelectorAll('[data-step]')];

function render(index) {
  current = index;
  const step = steps[index];
  document.querySelectorAll('.node.active, .repair-loop.active, .delivery.active').forEach(node => node.classList.remove('active'));
  for (const side of ['team', 'flow']) {
    byId(`${side}-status`).textContent = `${String(index + 1).padStart(2, '0')} / ${step.label}`;
    byId(`${side}-title`).textContent = step[side].title;
    byId(`${side}-text`).textContent = step[side].text;
    for (const id of step[side].active) byId(id).classList.add('active');
  }
  tabs.forEach((tab, i) => {
    tab.classList.toggle('active', i === index);
    tab.setAttribute('aria-pressed', String(i === index));
  });
  byId('step-count').textContent = `${index + 1} / ${steps.length}`;
  byId('step-insight').textContent = step.insight;
  byId('previous').disabled = index === 0;
  byId('next').textContent = index === steps.length - 1 ? 'Start again' : 'Next step';
  byId('next').setAttribute('aria-label', index === steps.length - 1 ? 'Restart walkthrough' : 'Next step');
}

function stop() {
  clearInterval(timer);
  timer = null;
  byId('play-label').textContent = current === steps.length - 1 ? 'Replay' : 'Play';
  byId('play-icon').textContent = '▶';
  byId('play').setAttribute('aria-label', 'Play the five-step walkthrough');
}

function select(index) {
  render(index);
  stop();
}

tabs.forEach((tab, i) => tab.addEventListener('click', () => select(i)));
byId('previous').addEventListener('click', () => select(Math.max(0, current - 1)));
byId('next').addEventListener('click', () => select((current + 1) % steps.length));
byId('play').addEventListener('click', () => {
  if (timer !== null) return stop();
  if (current === steps.length - 1) render(0);
  byId('play-label').textContent = 'Pause';
  byId('play-icon').textContent = 'Ⅱ';
  byId('play').setAttribute('aria-label', 'Pause walkthrough');
  timer = setInterval(() => {
    render(current + 1);
    if (current === steps.length - 1) stop();
  }, 6500);
});
document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
render(0);
