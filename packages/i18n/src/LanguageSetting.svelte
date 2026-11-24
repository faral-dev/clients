<script lang="ts">
  import { tick } from 'svelte';
  import { languages, locale, persistenceFailed, setLocale, t, type Locale } from './index';
  let { compact = false }: { compact?: boolean } = $props();
  let open = $state(false);
  let control: HTMLDetailsElement;
  let trigger: HTMLElement;
  const selected = $derived(languages.find(language => language.value === $locale)!);

  function choose(value: Locale) {
    setLocale(value);
    open = false;
    trigger.focus();
  }
  async function keydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      open = false;
      trigger.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      open = true;
      await tick();
      const options = Array.from(control.querySelectorAll<HTMLButtonElement>('.language-option'));
      const current = options.indexOf(document.activeElement as HTMLButtonElement);
      const next = current < 0 ? (event.key === 'ArrowDown' ? 0 : options.length - 1)
        : (current + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
      options[next]?.focus();
    }
  }
  function focusout(event: FocusEvent) {
    // A blur microtask can run before Chrome transfers focus on pointerdown.
    // Keep the menu mounted until the internal button receives its click.
    if (event.relatedTarget instanceof Node) {
      if (!control.contains(event.relatedTarget)) open = false;
      return;
    }
    setTimeout(() => { if (control && !control.contains(document.activeElement)) open = false; }, 0);
  }

</script>

<svelte:window onclick={(event) => { if (control && !control.contains(event.target as Node)) open = false; }} />
<div class="language-setting" class:compact>
  <div class="language-copy">
    <span class="language-label">{$t('settings.language')}</span>
    {#if !compact}<small>{$t('settings.languageDevice')}</small>{/if}
  </div>
  <details class="language-control" bind:this={control} bind:open onfocusout={focusout}>
    <summary onkeydown={keydown} bind:this={trigger} onclick={(event) => { event.preventDefault(); open = !open; }} class="language-trigger" aria-label={`${$t('settings.language')}: ${selected.label}`}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18M5 6.5h14M5 17.5h14"/></svg>
      <span>{selected.label}</span>
      <svg class="language-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg>
    </summary>
    <div class="language-menu" role="group" aria-label={$t('settings.language')}>
      {#each languages as language (language.value)}
        <button onkeydown={keydown} type="button" class="language-option" lang={language.value} aria-pressed={$locale === language.value} onclick={() => choose(language.value)}>
          <span>{language.label}</span>
          {#if $locale === language.value}<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>{/if}
        </button>
      {/each}
    </div>
  </details>
</div>
{#if $persistenceFailed}<p role="status">{$t('settings.languageSession')}</p>{/if}
<style>
  .language-setting { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: .75rem; color: var(--color-text-primary, inherit); }
  .language-copy { display: grid; gap: .3rem; }
  .language-label { font-size: .875rem; font-weight: 500; }
  small, p { font-size: .8125rem; color: var(--color-text-secondary, inherit); }
  .language-control { position: relative; flex-shrink: 0; }
  .language-trigger { display: flex; align-items: center; gap: .45rem; min-height: 36px; padding: .35rem .7rem; border: 1.5px solid var(--color-accent, #6251ff); border-radius: 999px; color: var(--color-accent, #6251ff); font-size: .875rem; font-weight: 600; line-height: 1.3; cursor: pointer; list-style: none; transition: background-color .15s, color .15s; }
  .language-trigger::-webkit-details-marker { display: none; }
  .language-trigger::marker { content: ''; }
  svg { width: 18px; height: 18px; flex-shrink: 0; }
  .language-chevron { width: 16px; height: 16px; transition: transform .15s; }
  .language-trigger:hover, details[open] .language-trigger { background: var(--color-accent, #6251ff); color: var(--color-text-inverse, #fff); }
  details[open] .language-chevron { transform: rotate(180deg); }
  .language-trigger:focus-visible, .language-option:focus-visible { outline: 3px solid var(--color-accent, #6251ff); outline-offset: 3px; }
  .language-menu { position: absolute; z-index: 60; top: calc(100% + .5rem); right: 0; width: 240px; max-width: calc(100vw - 2rem); padding: .5rem; border: 1px solid var(--color-border-primary, #e5e7eb); border-radius: 14px; background: var(--color-bg-elevated, var(--color-bg-primary, #fff)); box-shadow: 0 12px 40px rgb(0 0 0 / .16); }
  .language-option { display: flex; align-items: center; justify-content: space-between; gap: .75rem; width: 100%; min-height: 44px; padding: .65rem .8rem; border: 0; border-radius: 8px; background: transparent; color: inherit; font: inherit; font-size: .9375rem; line-height: 1.4; text-align: left; cursor: pointer; }
  .language-option:hover, .language-option:focus-visible { background: var(--color-bg-secondary, #f7f8fa); color: var(--color-accent, #6251ff); }
  .language-option[aria-pressed='true'] { background: var(--color-accent-subtle, rgba(98,81,255,.08)); color: var(--color-accent, #6251ff); font-weight: 600; }
  .compact .language-trigger > span { max-width: 6rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  @media (prefers-reduced-motion: reduce) { .language-trigger, .language-chevron { transition: none; } }
</style>
