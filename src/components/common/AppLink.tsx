import type {AnchorHTMLAttributes, MouseEvent, ReactNode} from 'react';
import {navigateTo} from '../../utils/router';

interface AppLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  to: string;
  replace?: boolean;
  children: ReactNode;
}

export function AppLink({to, replace = false, onClick, children, ...rest}: AppLinkProps) {
  function handleClick(e: MouseEvent<HTMLAnchorElement>) {
    onClick?.(e);
    if (e.defaultPrevented) return;
    if (
      e.button !== 0 ||
      e.metaKey ||
      e.ctrlKey ||
      e.shiftKey ||
      e.altKey ||
      rest.target === '_blank'
    ) {
      return;
    }
    e.preventDefault();
    navigateTo(to, replace);
    if (to.startsWith('/') && !to.includes('#')) {
      window.scrollTo({top: 0, behavior: 'auto'});
    }
  }

  return (
    <a href={to} onClick={handleClick} {...rest}>
      {children}
    </a>
  );
}
