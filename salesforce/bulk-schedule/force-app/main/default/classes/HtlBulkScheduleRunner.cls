/** מריץ את התזמונים של המשתמש שהעבודה רצה בשמו (בעל התזמון). */
public class HtlBulkScheduleRunner implements Schedulable {
    public void execute(SchedulableContext sc) {
        HtlBulkScheduleService.runDue();
    }
}
