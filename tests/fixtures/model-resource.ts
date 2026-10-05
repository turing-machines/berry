import {GenerationResource, ClassificationResource, type ModelAccess} from '../../machine/models/resource.ts'
import type {GenerationDescriptor, ClassificationDescriptor} from '../../machine/models/descriptor.ts'
import type {Generation} from '../../machine/models/generation.ts'
import type {Classification} from '../../machine/models/classification.ts'

// Controlled operation witnesses use the same constructor contract as providers.
// Capture callbacks once, preserving the fixture receiver for mutable observations.
export class ControlledGeneration extends GenerationResource {
  readonly definition
  readonly prepare
  readonly execute
  declare readonly recover?: NonNullable<Generation['recover']>
  constructor(descriptor: GenerationDescriptor, operation: Generation, access: ModelAccess = {identity: 'controlled-model'}) {
    super(descriptor, access)
    this.definition = operation.definition
    this.prepare = operation.prepare.bind(operation)
    this.execute = operation.execute.bind(operation)
    if (operation.recover) this.recover = operation.recover.bind(operation)
    if (operation.admission !== undefined) Object.defineProperty(this, 'admission', {value: operation.admission})
  }
}

export class ControlledClassification extends ClassificationResource {
  readonly definition
  readonly prepare
  readonly execute
  declare readonly recover?: NonNullable<Classification['recover']>
  constructor(descriptor: ClassificationDescriptor, operation: Classification, access: ModelAccess = {identity: 'controlled-model'}) {
    super(descriptor, access)
    this.definition = operation.definition
    this.prepare = operation.prepare.bind(operation)
    this.execute = operation.execute.bind(operation)
    if (operation.recover) this.recover = operation.recover.bind(operation)
    if (operation.admission !== undefined) Object.defineProperty(this, 'admission', {value: operation.admission})
  }
}
