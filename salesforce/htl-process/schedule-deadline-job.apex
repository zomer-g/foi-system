System.debug('SCHED ' + System.schedule('HTL deadline check (daily 07:00)', '0 0 7 * * ?', new HtlDeadlineJob()));
