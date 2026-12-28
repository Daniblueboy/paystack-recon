import { InputError } from './errors.ts';

const MAX_PROBLEMS_LISTED = 20;

/** Collects every problem, so a person can fix a file in one go. */
export class Problems {
  readonly #listed: string[] = [];
  #count = 0;

  add(where: string, problem: string): void {
    this.#count++;
    if (this.#listed.length < MAX_PROBLEMS_LISTED) this.#listed.push(`${where} ${problem}.`);
  }

  throwIfAny(): void {
    if (this.#count === 0) return;
    const unlisted = this.#count - this.#listed.length;
    throw new InputError(
      unlisted > 0 ? [...this.#listed, `...and ${unlisted} more.`] : this.#listed,
    );
  }
}
