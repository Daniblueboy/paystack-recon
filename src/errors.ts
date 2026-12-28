/** Thrown when the data supplied cannot be trusted. Lists every problem found, up to a limit. */
export class InputError extends Error {
  override readonly name = 'InputError';
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`The data supplied has a problem:\n- ${problems.join('\n- ')}`);
    this.problems = problems;
  }
}
