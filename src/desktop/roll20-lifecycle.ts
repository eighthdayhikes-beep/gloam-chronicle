/** Minimal promise queue: every task starts only after the previous one settles. */
export class SerialLifecycle {
  private tail:Promise<unknown>=Promise.resolve();
  private pending=0;
  run<T>(task:()=>T|Promise<T>):Promise<T>{
    this.pending++;
    const next=this.tail.then(task,task);
    this.tail=next.then(()=>{this.pending--;},()=>{this.pending--;});
    return next;
  }
  get busy(){return this.pending>0;}
}
