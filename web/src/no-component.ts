/** What every form and list calls a record that belongs to no single component. */
export const NO_COMPONENT = 'The whole project';

/** The empty choice of a "points to" field: only a component field means the whole project. */
export const emptyRefLabel = (key: string) => (key === 'part_id' ? NO_COMPONENT : key === 'parent_id' ? 'The top level' : 'None');
