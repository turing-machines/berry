import type { ClassificationResult, Questions } from '../../machine/models/classification.ts'

export const questions: Questions = {
  problem: {type:'noul',instructions:'Does the input report an experienced problem?'},
  topic: {type:'choice',instructions:'Which topic?',criteria:{billing:'Payments',technical:'Broken functionality',other:'Other'}},
  urgency: {type:'score',instructions:'How urgent?',criteria:['Can wait','Needs attention soon','Needs immediate attention']},
}

export const answers: ClassificationResult['answers'] = {
  problem: { type: 'noul', noul: 0.95 },
  topic: { type: 'choice', choice: 'billing', confidence: 0.8, probabilities: { billing: 0.8, technical: 0.1, other: 0.1 } },
  urgency: { type: 'score', score: 1.7, confidence: 0.8, probabilities: { '0': 0.1, '1': 0.1, '2': 0.8 },
    legend: { '0': 'Can wait', '1': 'Needs attention soon', '2': 'Needs immediate attention' } },
}
export const classification = { model: 'typesafe/jev-1.13-20260917', id: 'classification-id', provider: 'TypeSafe', answers,
  usage: { input_tokens: 400, output_tokens: 30, cost: 0.0000168 } }

export const nativeClassification = {...classification, answers: {...answers,
  urgency:{type:'choice',choice:'2',confidence:0.8,probabilities:{'0':0.1,'1':0.1,'2':0.8}}}}
export const nativeOutput = {problem:0.95,topic:'billing',urgency:2}
